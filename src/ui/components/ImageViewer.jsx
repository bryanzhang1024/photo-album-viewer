import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ChevronLeftIcon, ChevronRightIcon, InfoIcon, RotateIcon, FullscreenIcon, FitIcon,
  DualPageIcon, TrashIcon, HeartIcon, CopyIcon, CopyPathIcon, RevealIcon
} from '../icons';
import { localImageUrl } from '../data/album';
import { loadFavorites, subscribeFavorites, isImageFavorited, toggleImageFavorite } from '../data/favorites';
import { invoke, CHANNELS } from '../data/ipc';
import useSettings from '../hooks/useSettings';
import './viewer.css';

function formatSize(bytes) {
  if (!bytes) return '—';
  if (bytes > 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// 旧版 3.x 查看器的手势：左键单击放大一档。按下到松开短于 200ms、位移小于 5px
// 才算单击，位移更大按拖动处理，避免想拖图时误放大。
const CLICK_MAX_MS = 200;
const CLICK_MAX_DISTANCE = 5;
const NAV_HOTZONE_WIDTH = 96;

/** 大图查看器：单页 / 双页、缩放、旋转、信息面板、收藏、移到废纸篓、Esc 关闭。 */
export default function ImageViewer({
  images,
  initialIndex = 0,
  totalCount = null,
  hasMore = false,
  onLoadMore = null,
  title,
  albumPath,
  albumName,
  onClose,
  onDeleted
}) {
  const [position, setPosition] = useState(() => {
    const index = Math.max(0, Math.min(initialIndex, images.length - 1));
    return { index, path: images[index]?.path };
  });
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [infoOpen, setInfoOpen] = useState(false);
  const settings = useSettings();
  const [dual, setDual] = useState(Boolean(settings.defaultDualPageViewer));
  const [naturalSize, setNaturalSize] = useState(null);
  const [brokenLeft, setBrokenLeft] = useState(false);
  const [brokenRight, setBrokenRight] = useState(false);
  const [barVisible, setBarVisible] = useState(false);
  const [navSide, setNavSide] = useState(null);
  const [notice, setNotice] = useState('');
  const copyGeneration = useRef(0);
  const wheelRef = useRef({ delta: 0, lastFlip: 0 });
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [favorites, setFavorites] = useState(null);
  const dragRef = useRef(null);
  const clickRef = useRef(null);
  const pendingAdvanceRef = useRef(null);
  const trackedIndex = images[position.index]?.path === position.path
    ? position.index
    : images.findIndex((item) => item.path === position.path);
  const safeIndex = trackedIndex >= 0 ? trackedIndex : Math.max(0, Math.min(position.index, images.length - 1));
  const current = images[safeIndex];
  const currentAlbumPath = current?.albumPath || albumPath;
  const currentAlbumName = current?.albumName || albumName;
  const next = dual ? images[safeIndex + 1] : null;
  const displayTotal = Number.isFinite(totalCount) && totalCount > images.length ? totalCount : images.length;

  const selectImage = useCallback((index) => {
    pendingAdvanceRef.current = null;
    setPosition({ index, path: images[index]?.path });
  }, [images]);

  useLayoutEffect(() => {
    const pending = pendingAdvanceRef.current;
    if (pending && (pending.path !== current?.path || pending.dual !== dual)) {
      pendingAdvanceRef.current = null;
    } else if (pending && images.length > pending.target) {
      selectImage(pending.target);
      return;
    } else if (!hasMore) {
      pendingAdvanceRef.current = null;
    }
    // Keep the stable path on reorder, using the nearest surviving slot after deletion.
    if (current && (position.index !== safeIndex || position.path !== current.path)) {
      setPosition({ index: safeIndex, path: current.path });
    }
  }, [current, dual, hasMore, images.length, position, safeIndex, selectImage]);

  useLayoutEffect(() => {
    setBrokenLeft(false);
    setNaturalSize(null);
  }, [current?.path]);

  useLayoutEffect(() => {
    setBrokenRight(false);
  }, [next?.path]);

  useLayoutEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setRotation(0);
  }, [current?.path, next?.path]);

  useEffect(() => {
    document.body.classList.add('viewer-open');
    return () => document.body.classList.remove('viewer-open');
  }, []);

  const applyFavorites = useCallback((nextFavorites) => {
    setFavorites((currentFavorites) => (
      nextFavorites && (nextFavorites.version ?? 0) >= (currentFavorites?.version ?? 0)
        ? nextFavorites
        : currentFavorites
    ));
  }, []);

  useEffect(() => {
    let alive = true;
    loadFavorites().then((data) => { if (alive) applyFavorites(data); }).catch(() => {});
    const off = subscribeFavorites(applyFavorites);
    return () => {
      alive = false;
      off();
    };
  }, [applyFavorites]);

  const go = useCallback((delta) => {
    const step = dual ? 2 : 1;
    const total = Math.max(1, images.length);
    const target = safeIndex + delta * step;
    pendingAdvanceRef.current = null;
    if (target >= total && hasMore) {
      if (typeof onLoadMore === 'function') {
        pendingAdvanceRef.current = { path: current?.path, dual, target: images.length };
        onLoadMore();
      }
      return;
    }
    if (target >= total) {
      setNotice('已到末尾，已回到第一张');
      selectImage(0);
    } else if (target < 0) {
      if (hasMore) {
        setNotice('已到开头，尚未加载全部图片');
        if (safeIndex > 0) selectImage(0);
        return;
      }
      setNotice('已到开头，已回到最后一张');
      selectImage(total - 1 - ((total - 1) % step));
    } else {
      selectImage(target);
    }
  }, [dual, images.length, safeIndex, current?.path, hasMore, onLoadMore, selectImage]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(''), 3000);
    return () => clearTimeout(timer);
  }, [notice]);

  // 底部工具栏默认隐藏：只有鼠标进入窗口底部区域（或悬停在工具栏本身）才出现。
  const syncBarFromPointer = (event) => {
    // 查看器是 fixed 全屏，窗口底边就是查看器底边
    const viewportHeight = window.innerHeight || 0;
    setBarVisible(viewportHeight - event.clientY <= 90);
  };

  const close = useCallback(() => onClose?.(), [onClose]);

  // 旋转方向由设置决定：默认顺时针，选逆时针时整体反向。
  const rotateBy = useCallback((steps) => {
    const direction = settings.rotationDirection === 'left' ? -1 : 1;
    setRotation((value) => value + direction * 90 * steps);
  }, [settings.rotationDirection]);

  // 竖图自动旋转：主图加载后记录尺寸，若是竖图且方向未动过，按设置转一次。
  const onPrimaryImageLoad = (event) => {
    const image = event.currentTarget;
    setBrokenLeft(false);
    if (image.naturalWidth && image.naturalHeight) {
      setNaturalSize({ width: image.naturalWidth, height: image.naturalHeight });
    }
    if (!settings.autoRotateVerticalImages) return;
    if (rotation !== 0) return;
    if (image.naturalHeight > image.naturalWidth) {
      setRotation(settings.rotationDirection === 'left' ? -90 : 90);
    }
  };
  const onSecondaryImageLoad = () => {
    setBrokenRight(false);
  };

  // 缩放统一口径：设置里的缩放步长（默认 20%）。＋/－、快捷键、⌘滚轮、左键单击共用。
  const zoomIn = useCallback(() => {
    setZoom((value) => Math.min(8, value * (1 + settings.zoomStep)));
  }, [settings.zoomStep]);
  const zoomOut = useCallback(() => {
    setZoom((value) => Math.max(0.2, value / (1 + settings.zoomStep)));
  }, [settings.zoomStep]);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      document.documentElement.requestFullscreen().catch(() => {});
    }
  }, []);

  // 旧版双模：普通滚轮翻页，⌘/Ctrl+滚轮缩放。
  // Smooze 这类平滑滚动会连续发很多小 delta，所以累计到阈值再翻页，并加冷却。
  const onWheel = (event) => {
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      const factor = event.deltaY > 0 ? 0.9 : 1.1;
      setZoom((value) => Math.min(8, Math.max(0.2, value * factor)));
      return;
    }
    const now = Date.now();
    const state = wheelRef.current;
    if (now - state.lastFlip < 220) {
      state.delta = 0;
      return;
    }
    state.delta += event.deltaY;
    if (Math.abs(state.delta) >= 100) {
      state.lastFlip = now;
      const direction = state.delta > 0 ? 1 : -1;
      state.delta = 0;
      go(direction);
    }
  };

  // 翻页箭头、解码失败提示等按钮在舞台内部：点在按钮上不当作放大。
  const isControlTarget = (event) => Boolean(event?.target?.closest?.('button, a, input, [role="menu"]'));

  const onMouseDown = (event) => {
    if (event.button !== 0 || isControlTarget(event)) {
      dragRef.current = null;
      clickRef.current = null;
      return;
    }
    clickRef.current = { time: performance.now(), x: event.clientX, y: event.clientY };
    dragRef.current = { x: event.clientX, y: event.clientY, px: pan.x, py: pan.y };
  };
  const syncNavFromStagePointer = (event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const stageWidth = rect.width > 0 ? rect.width : Math.max(0, (window.innerWidth || 0) - (infoOpen ? 300 : 0));
    if (stageWidth <= 0) {
      setNavSide(null);
      return;
    }
    const offsetX = event.clientX - rect.left;
    if (offsetX >= 0 && offsetX <= NAV_HOTZONE_WIDTH) {
      setNavSide('left');
    } else if (offsetX <= stageWidth && stageWidth - offsetX <= NAV_HOTZONE_WIDTH) {
      setNavSide('right');
    } else {
      setNavSide(null);
    }
  };

  const onMouseMove = (event) => {
    if (dragRef.current) {
      setNavSide(null);
      setPan({
        x: dragRef.current.px + (event.clientX - dragRef.current.x),
        y: dragRef.current.py + (event.clientY - dragRef.current.y)
      });
      return;
    }
    syncNavFromStagePointer(event);
  };
  // 松开时才算单击：短按 + 小位移 → 放大一档；否则是拖动，只平移。
  const endDrag = (event) => {
    dragRef.current = null;
    const start = clickRef.current;
    clickRef.current = null;
    if (!start || !event || event.button !== 0 || isControlTarget(event)) return;
    const elapsed = performance.now() - start.time;
    const distance = Math.hypot(event.clientX - start.x, event.clientY - start.y);
    if (elapsed < CLICK_MAX_MS && distance < CLICK_MAX_DISTANCE) zoomIn();
  };

  const favorited = current ? isImageFavorited(favorites, current.path) : false;
  const toggleFavorite = async () => {
    if (!current) return;
    try {
      await toggleImageFavorite(current, currentAlbumPath, currentAlbumName);
      const fresh = await loadFavorites();
      applyFavorites(fresh);
    } catch (error) {
      console.warn('收藏失败:', error.message);
    }
  };

  const copyCurrent = useCallback(async (mode) => {
    if (!current) return;
    const generation = ++copyGeneration.current;
    try {
      const result = mode === 'path'
        ? await invoke(CHANNELS.COPY_PATHS_TO_CLIPBOARD, [current.path])
        : await invoke(CHANNELS.COPY_IMAGE_TO_CLIPBOARD, current.path, 'file');
      if (!result?.success) throw new Error(result?.error || '复制失败');
      if (generation === copyGeneration.current) setNotice(mode === 'path' ? '已复制路径' : '已复制原图');
    } catch (error) {
      if (generation === copyGeneration.current) setNotice(`复制失败：${error?.message || '请重试'}`);
    }
  }, [current]);

  const revealCurrent = useCallback(async () => {
    if (!current) return;
    try {
      const result = await invoke(CHANNELS.SHOW_IN_FOLDER, current.path);
      if (!result?.success) throw new Error(result?.error || '无法在 Finder 中显示');
    } catch (error) {
      window.alert(error?.message || '无法在 Finder 中显示');
    }
  }, [current]);


  useEffect(() => {
    const onZoomCommand = (event) => {
      const command = event.detail?.command;
      if (command === 'zoom-in') {
        zoomIn();
      } else if (command === 'zoom-out') {
        zoomOut();
      } else if (command === 'zoom-reset') {
        setZoom(1);
        setPan({ x: 0, y: 0 });
      }
    };
    const onCopyCommand = () => copyCurrent('file');
    const onCopyPathCommand = () => copyCurrent('path');
    window.addEventListener('pav:viewer-zoom', onZoomCommand);
    window.addEventListener('pav:copy-image', onCopyCommand);
    window.addEventListener('pav:copy-image-path', onCopyPathCommand);
    return () => {
      window.removeEventListener('pav:viewer-zoom', onZoomCommand);
      window.removeEventListener('pav:copy-image', onCopyCommand);
      window.removeEventListener('pav:copy-image-path', onCopyPathCommand);
    };
  }, [copyCurrent, zoomIn, zoomOut]);

  const deleteCurrent = async () => {
    if (!current) return;
    const confirmed = window.confirm('把这张图片移到废纸篓？');
    if (!confirmed) return;
    const result = await invoke(CHANNELS.TRASH_IMAGE, current.path);
    if (!result?.success) {
      window.alert(result?.error || '移到废纸篓失败');
      return;
    }
    const nextCandidate = images[safeIndex + 1] || images[safeIndex - 1] || null;
    pendingAdvanceRef.current = null;
    onDeleted?.(current);
    if (images.length <= 1) {
      close();
      return;
    }
    setPosition((previous) => previous.path === current.path
      ? { index: Math.min(safeIndex, images.length - 2), path: nextCandidate?.path }
      : previous);
  };

  // 查看器键位：用 ref 保持最新回调，避免拖图/移动鼠标时反复重绑 window 监听。
  const keyActionsRef = useRef(null);
  keyActionsRef.current = {
    close, go, infoOpen, copyCurrent, toggleFullscreen, rotateBy,
    zoomIn, zoomOut, toggleFavorite, revealCurrent, deleteCurrent,
    randomImage: async () => {
      const canLoad = hasMore && typeof onLoadMore === 'function';
      const count = canLoad ? displayTotal : images.length;
      if (count < 2) return;
      const offset = 1 + Math.floor(Math.random() * (count - 1));
      const target = (safeIndex + offset) % count;
      if (target < images.length) {
        selectImage(target);
        return;
      }
      const pending = { path: current?.path, dual, target };
      pendingAdvanceRef.current = pending;
      try {
        // Paged callers can load through this absolute index rather than just the next page.
        if (await onLoadMore(target) !== false) return;
      } catch { /* Keep showing the current photo if loading fails. */ }
      if (pendingAdvanceRef.current === pending) pendingAdvanceRef.current = null;
    }
  };

  useEffect(() => {
    const isPlainKey = (event) => !event.metaKey && !event.ctrlKey && !event.altKey;
    const onKey = (event) => {
      const actions = keyActionsRef.current;
      const key = event.key;
      const lower = String(key).toLowerCase();
      // ⌥⌘C 只由原生菜单处理，避免键盘事件再写一次（macOS 也可能报告 ç）。
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && lower === 'c') {
        event.preventDefault();
        actions.copyCurrent('file');
        return;
      }
      if (key === 'Escape' || key === 'Backspace') {
        event.preventDefault();
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
          return;
        }
        if (actions.infoOpen) {
          setInfoOpen(false);
          return;
        }
        actions.close();
        return;
      }
      if (key === 'ArrowLeft' || (isPlainKey(event) && lower === 'a')) {
        actions.go(-1);
        return;
      }
      if (key === 'ArrowRight' || (isPlainKey(event) && lower === 'd')) {
        actions.go(1);
        return;
      }
      if (key === '+' || key === '=') {
        actions.zoomIn();
        return;
      }
      if (key === '-' || key === '_') {
        actions.zoomOut();
        return;
      }
      if (!isPlainKey(event)) return;
      if (lower === 'i') {
        setInfoOpen((value) => !value);
      } else if (lower === 'v') {
        setDual((value) => !value);
      } else if (lower === 'f') {
        actions.toggleFullscreen();
      } else if (lower === 'e') {
        actions.rotateBy(1);
      } else if (lower === 'q') {
        actions.rotateBy(-1);
      } else if (lower === 'r') {
        actions.randomImage();
      } else if (lower === 'c') {
        actions.toggleFavorite();
      } else if (lower === 't') {
        setBarVisible((value) => !value);
      } else if (lower === 'o') {
        actions.revealCurrent();
      }
    };
    const onDeleteKey = (event) => {
      if (event.key !== 'Delete' || !isPlainKey(event)) return;
      event.preventDefault();
      keyActionsRef.current.deleteCurrent();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keydown', onDeleteKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keydown', onDeleteKey);
    };
  }, []);

  if (!current) return null;
  const transform = `translate(${pan.x}px, ${pan.y}px) scale(${zoom}) rotate(${rotation}deg)`;

  return (
    <div
      className="viewer"
      role="dialog"
      aria-label="大图查看器"
      onMouseMove={syncBarFromPointer}
      onMouseLeave={() => {
        setBarVisible(false);
        setNavSide(null);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <div className="viewer-top">
        <button className="icon-button" type="button" aria-label="关闭" title="关闭查看器（Esc）"
          onClick={close}><ChevronLeftIcon /></button>
        <div className="viewer-title" title={currentAlbumPath}>
          {current.name} <span>· {safeIndex + 1}{dual && next ? `–${safeIndex + 2}` : ''} / {displayTotal}</span>
        </div>
        <div className="viewer-top-right">
          <button className={`icon-button${infoOpen ? ' active' : ''}`} type="button" aria-label="图片信息"
            title="图片信息（i）" aria-pressed={infoOpen}
            onClick={() => setInfoOpen((value) => !value)}><InfoIcon /></button>
          <button className={`icon-button favorite-toggle${favorited ? ' favorited' : ''}`} type="button" aria-label="收藏"
            title={favorited ? '取消收藏' : '收藏这张图片'}
            aria-pressed={favorited} onClick={toggleFavorite}><HeartIcon /></button>
        </div>
      </div>

      <div
        className="viewer-stage"
        onWheel={onWheel}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={endDrag}
        onMouseLeave={(event) => {
          setNavSide(null);
          endDrag(event);
        }}
        style={{ marginRight: infoOpen ? 300 : 0 }}
      >
        {dual ? (
          <div className="viewer-pair">
            {brokenLeft ? (
              <div className="viewer-broken" role="status">
                <div>这张图片无法解码。</div>
              </div>
            ) : (
              <img key={current.path} src={localImageUrl(current.path)} alt={current.name} style={{ transform }}
                draggable={false} onLoad={onPrimaryImageLoad} onError={() => setBrokenLeft(true)} />
            )}
            {next ? (
              brokenRight ? (
                <div className="viewer-broken" role="status">
                  <div>这张图片无法解码。</div>
                </div>
              ) : (
                <img key={next.path} src={localImageUrl(next.path)} alt={next.name} style={{ transform }}
                  draggable={false} onLoad={onSecondaryImageLoad} onError={() => setBrokenRight(true)} />
              )
            ) : null}
          </div>
        ) : brokenLeft ? (
          <div className="viewer-broken" role="status">
            <div>这张图片无法解码。</div>
            {safeIndex < images.length - 1 || hasMore ? (
              <button className="btn-primary" type="button" onClick={() => go(1)}>看下一张</button>
            ) : (
              <button className="btn-primary" type="button" onClick={close}>关闭查看器</button>
            )}
          </div>
        ) : (
          <img key={current.path} className="viewer-image" src={localImageUrl(current.path)} alt={current.name}
            style={{ transform }} draggable={false} onLoad={onPrimaryImageLoad} onError={() => setBrokenLeft(true)} />
        )}
        <button className={`viewer-nav left${navSide === 'left' ? ' visible' : ''}`} type="button" aria-label="上一张"
          title={hasMore ? '上一张（←）' : '上一张（←，到头会回到最后一张）'} onClick={() => go(-1)}>
          <ChevronLeftIcon />
        </button>
        <button className={`viewer-nav right${navSide === 'right' ? ' visible' : ''}`} type="button" aria-label="下一张"
          title="下一张（→，到头会回到第一张）" onClick={() => go(1)}>
          <ChevronRightIcon />
        </button>
      </div>

      {infoOpen ? (
        <aside className="viewer-info">
          <div className="vi-head">图片信息</div>
          <dl>
            <dt>文件名</dt><dd>{current.name}</dd>
            <dt>所属</dt><dd>{currentAlbumName || title || '—'}</dd>
            <dt>大小</dt><dd>{formatSize(current.size)}</dd>
            <dt>尺寸</dt><dd>{naturalSize ? `${naturalSize.width} × ${naturalSize.height}` : '—'}</dd>
            <dt>修改时间</dt><dd>{formatDate(current.lastModified || current.mtimeMs)}</dd>
            <dt>序号</dt><dd>{safeIndex + 1} / {displayTotal}</dd>
            <dt>位置</dt><dd className="path">{currentAlbumPath}</dd>
            <dt>完整路径</dt><dd className="path">{current.path}</dd>
          </dl>
        </aside>
      ) : null}

      <div className={`viewer-bar${barVisible ? '' : ' hidden'}`}>
        <button className="icon-button" type="button" aria-label="缩小" title="缩小（- 或 ⌘滚轮）" onClick={zoomOut}>−</button>
        <span className="viewer-zoom">{Math.round(zoom * 100)}%</span>
        <button className="icon-button" type="button" aria-label="放大" title="放大（+、⌘滚轮或单击图片）" onClick={zoomIn}>＋</button>
        <span className="viewer-sep" />
        <button className="icon-button" type="button" aria-label="旋转" title="旋转 90°（E / Q）" onClick={() => rotateBy(1)}><RotateIcon /></button>
        <button className={`icon-button${dual ? ' active' : ''}`} type="button" aria-label="双页" title="双页查看（V）" aria-pressed={dual}
          onClick={() => setDual((value) => !value)}><DualPageIcon /></button>
        <button className="icon-button" type="button" aria-label="适应窗口" title="适应窗口：缩放到能看全整张（100%）"
          onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}><FitIcon /></button>
        <button className="icon-button" type="button" aria-label="全屏" title="进入 / 退出全屏（F）" onClick={toggleFullscreen}><FullscreenIcon /></button>
        <span className="viewer-sep" />
        <button className="icon-button" type="button" aria-label="复制文件" title="复制原始文件，可粘贴到 Finder（⌘C）" onClick={() => copyCurrent('file')}><CopyIcon /></button>
        <button className="icon-button" type="button" aria-label="复制路径" title="复制完整路径（⌥⌘C）" onClick={() => copyCurrent('path')}><CopyPathIcon /></button>
        <button className="icon-button" type="button" aria-label="在 Finder 中显示" title="在访达中显示这张图" onClick={revealCurrent}><RevealIcon /></button>
        <span className="viewer-spacer" />
        <button className="icon-button danger" type="button" aria-label="移到废纸篓" title="把这张图移到废纸篓（会二次确认）" onClick={deleteCurrent}><TrashIcon /></button>
      </div>
      {notice ? <div className="viewer-toast" role="status">{notice}</div> : null}
    </div>
  );
}
