import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ChevronLeftIcon, ChevronRightIcon, InfoIcon, RotateIcon, FullscreenIcon, FitIcon,
  DualPageIcon, TrashIcon, HeartIcon, CopyIcon, CopyPathIcon, RevealIcon
} from '../icons';
import { confirmAction } from '../data/dialog';
import { imageTrashTarget, revealInFinder, trashImage } from '../data/files';
import { localImageUrl } from '../data/album';
import { useFavoritesSnapshot, setImageFavorite } from '../data/favorites';
import { invoke, CHANNELS } from '../data/ipc';
import { isEditable, isHandledKey, isKeyboardControl, isPlainKey, isTrashKey } from '../hooks/interactionKeys';
import { toggleWindowFullscreen } from '../data/window';
import { useUILayer } from '../hooks/useUILayers';
import useSettings from '../hooks/useSettings';
import useViewerPreloads from './useViewerPreloads';
import { pageGeometry, POSE_FIT, zoomAt } from './viewerGeometry';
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
const DOUBLE_CLICK_WAIT_MS = 280;
const NAV_HOTZONE_WIDTH = 96;
const EXIF_ORIENTATIONS = {
  1: '正常', 2: '水平镜像', 3: '旋转 180°', 4: '垂直镜像',
  5: '沿主对角线镜像', 6: '右旋 90°', 7: '沿副对角线镜像', 8: '左旋 90°'
};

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
  const spreadAnchor = useRef(position.path);
  const openingPosition = useRef(position);
  const [poses, setPoses] = useState({});
  const [activePath, setActivePath] = useState(null);
  const [metadata, setMetadata] = useState(null);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0, pixelRatio: 1 });
  const stageRef = useRef(null);
  const infoRef = useRef(null);
  const pointer = useRef(null);
  const clickTimer = useRef(null);
  const clickSequence = useRef(null);
  const lastFrame = useRef(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const settings = useSettings();
  const [dual, setDual] = useState(Boolean(settings.defaultDualPageViewer));
  const [barVisible, setBarVisible] = useState(false);
  const manualBar = useRef(null);
  const suppressBarHover = useRef(false);
  const viewerRef = useRef(null);
  const barRef = useRef(null);
  const trashInProgress = useRef(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [navSide, setNavSide] = useState(null);
  const [notice, setNotice] = useState('');
  const copyGeneration = useRef(0);
  const wheelRef = useRef({ delta: 0, lastFlip: 0 });
  const wheelHandler = useRef(null);
  const { lookup } = useFavoritesSnapshot();
  const dragRef = useRef(null);
  const clickRef = useRef(null);
  const pendingAdvanceRef = useRef(null);
  const [pageError, setPageError] = useState(null);
  const previousSpreads = useRef(new Map());
  const singleSteps = useRef(new Map());
  const trackedIndex = images[position.index]?.path === position.path
    ? position.index
    : images.findIndex((item) => item.path === position.path);
  const safeIndex = trackedIndex >= 0 ? trackedIndex : Math.max(0, Math.min(position.index, images.length - 1));
  const first = images[safeIndex];
  const candidate = dual ? images[safeIndex + 1] : null;
  const { entryFor, sizeFor, complete, decodeFailed } = useViewerPreloads(
    images, safeIndex, safeIndex + Number(Boolean(candidate)), hasMore
  );
  const rotationOf = (image, pose) => pose?.rotation
    ?? (settings.autoRotateVerticalImages && sizeFor(image)?.height > sizeFor(image)?.width ? 90 : 0);
  // Q/E is a temporary view pose; it must not reflow an already displayed spread.
  const canShareSpread = (image) => {
    const size = sizeFor(image);
    if (!size) return false;
    const turned = Math.abs(rotationOf(image) % 180) === 90;
    return (turned ? size.height <= size.width : size.width <= size.height);
  };
  const canPair = (index) => {
    const left = images[index];
    const right = images[index + 1];
    return Boolean(left && right && right.path !== spreadAnchor.current
      && singleSteps.current.get(left.path) !== right.path
      && canShareSpread(left) && canShareSpread(right));
  };
  const next = candidate && canPair(safeIndex) ? candidate : null;
  const activeRight = Boolean(next && next.path === activePath);
  const current = activeRight ? next : first;
  const activeIndex = activeRight ? safeIndex + 1 : safeIndex;
  const currentAlbumPath = current?.albumPath || albumPath;
  const currentAlbumName = current?.albumName || albumName;
  const displayTotal = Number.isFinite(totalCount) && totalCount > images.length ? totalCount : images.length;

  const rememberStep = useCallback((from, to, step) => {
    const left = images[from];
    if (!left) return;
    const adjacent = images[from + 1]?.path;
    if (step === 1 && adjacent) singleSteps.current.set(left.path, adjacent);
    else singleSteps.current.delete(left.path);
    previousSpreads.current.set(images[to]?.path, { source: left.path, adjacent, step });
  }, [images]);

  const selectImage = useCallback((index) => {
    pendingAdvanceRef.current = null;
    setPageError(null);
    setPosition({ index, path: images[index]?.path });
  }, [images]);

  const toggleDualPage = () => {
    if (dual && activeRight) selectImage(activeIndex);
    setDual(!dual);
  };

  useLayoutEffect(() => {
    const pending = pendingAdvanceRef.current;
    if (pending) {
      const target = pending.step ? safeIndex + pending.step : pending.target;
      if (pending.path !== first?.path || pending.dual !== dual) {
        pendingAdvanceRef.current = null;
      } else if (images.length > target) {
        if (dual && pending.step) rememberStep(safeIndex, target, pending.step);
        selectImage(target);
        return;
      } else if (!hasMore) {
        pendingAdvanceRef.current = null;
      }
    }
    // Keep the stable path on reorder, using the nearest surviving slot after deletion.
    if (first && (position.index !== safeIndex || position.path !== first.path)) {
      setPosition({ index: safeIndex, path: first.path });
    }
  }, [first, dual, hasMore, images.length, position, safeIndex, rememberStep, selectImage]);
  useLayoutEffect(() => () => { pendingAdvanceRef.current = null; }, []);

  const hasCurrent = Boolean(current);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    const measure = () => {
      const { width, height } = stage.getBoundingClientRect();
      const pixelRatio = window.devicePixelRatio || 1;
      setStageSize(previous => previous.width === width && previous.height === height
        && previous.pixelRatio === pixelRatio ? previous : { width, height, pixelRatio });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    const handleWheel = event => wheelHandler.current(event);
    stage.addEventListener('wheel', handleWheel, { passive: false });
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      stage.removeEventListener('wheel', handleWheel);
      window.removeEventListener('resize', measure);
    };
  }, [hasCurrent, infoOpen]);

  useLayoutEffect(() => {
    setPoses({});
    setActivePath(null);
    pointer.current = null;
    dragRef.current = null;
    clickRef.current = null;
    clickSequence.current = null;
    clearTimeout(clickTimer.current);
    return () => clearTimeout(clickTimer.current);
  }, [first?.path, dual]);

  useEffect(() => {
    if (!infoOpen || !current) return undefined;
    let alive = true;
    const path = current.path;
    invoke(CHANNELS.GET_IMAGE_METADATA, path).then(response => {
      if (alive && response?.success) setMetadata({ path, ...response.metadata });
    }).catch(() => {});
    return () => { alive = false; };
  }, [infoOpen, current?.path]);

  useEffect(() => {
    document.body.classList.add('viewer-open');
    return () => document.body.classList.remove('viewer-open');
  }, []);

  const requestPage = async ({ target, step }) => {
    if (target < images.length) {
      if (dual && step) rememberStep(safeIndex, target, step);
      selectImage(target);
      return;
    }
    if (typeof onLoadMore !== 'function') return;
    const existing = pendingAdvanceRef.current;
    if (existing?.target === target && existing.step === step && existing.dual === dual
      && existing.path === first?.path) return;
    const request = { path: first?.path, dual, target, step };
    pendingAdvanceRef.current = request;
    setPageError(null);
    try {
      if (await onLoadMore(target) !== false) return;
    } catch {
      // Preserve the current image and let the viewer retry the same navigation.
    }
    if (pendingAdvanceRef.current === request) {
      pendingAdvanceRef.current = null;
      setPageError(request);
    }
  };

  const go = delta => {
    const total = images.length;
    if (!total) return;
    const startOfPreviousSpread = (end) => {
      if (!dual) return end - 1;
      const destination = images[end % total]?.path;
      const remembered = previousSpreads.current.get(destination);
      if (remembered) {
        const start = end - remembered.step;
        if (images[start]?.path === remembered.source
          && (remembered.step === 1 || images[start + 1]?.path === remembered.adjacent)) return start;
      }
      let start = 0;
      for (let index = 0; index < end;) {
        start = index;
        index += index + 1 < end && canPair(index) ? 2 : 1;
      }
      return start;
    };
    const step = next ? 2 : 1;
    const target = delta > 0 ? safeIndex + step : startOfPreviousSpread(safeIndex);
    if (delta > 0 && target >= total && hasMore) {
      void requestPage({ target, step });
      return;
    }
    pendingAdvanceRef.current = null;
    setPageError(null);
    if (delta < 0 && safeIndex === 0) {
      if (hasMore) {
        setNotice('已到开头，尚未加载全部图片');
        return;
      }
      setNotice('已到开头，已回到最后一张');
      const previous = startOfPreviousSpread(total);
      if (dual) rememberStep(previous, 0, total - previous);
      selectImage(previous);
    } else if (target >= total) {
      setNotice('已到末尾，已回到第一张');
      if (dual) rememberStep(safeIndex, 0, step);
      selectImage(0);
    } else {
      if (dual && delta > 0) rememberStep(safeIndex, target, step);
      if (dual && delta < 0) rememberStep(target, safeIndex, safeIndex - target);
      selectImage(target);
    }
  };

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(''), 3000);
    return () => clearTimeout(timer);
  }, [notice]);

  useLayoutEffect(() => {
    if (!hasCurrent) return undefined;
    const previous = document.activeElement;
    const viewer = viewerRef.current;
    const focusViewer = () => viewer.focus({ preventScroll: true });
    const keepFocus = (event) => {
      if (!viewer.contains(event.target)) focusViewer();
    };
    focusViewer();
    document.addEventListener('focusin', keepFocus);
    return () => {
      document.removeEventListener('focusin', keepFocus);
      if (previous?.isConnected && (viewer.contains(document.activeElement) || document.activeElement === document.body)) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [hasCurrent]);

  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    if (!barVisible && bar.contains(document.activeElement)) viewerRef.current?.focus({ preventScroll: true });
    bar.inert = !barVisible;
  }, [barVisible, hasCurrent]);

  useEffect(() => {
    let current = true;
    let receivedEvent = false;
    const off = window.electronAPI?.on?.(CHANNELS.WINDOW_FULLSCREEN_CHANGED, (value) => {
      receivedEvent = true;
      setFullscreen(value === true);
    });
    invoke(CHANNELS.GET_WINDOW_FULLSCREEN).then((value) => {
      if (current && !receivedEvent) setFullscreen(value === true);
    }).catch(() => {});
    return () => {
      current = false;
      if (typeof off === 'function') off();
      else window.electronAPI?.removeListener?.(CHANNELS.WINDOW_FULLSCREEN_CHANGED);
    };
  }, []);

  const syncBarFromPointer = (event) => {
    const nearBottom = window.innerHeight - event.clientY <= 90;
    if (!nearBottom) suppressBarHover.current = false;
    setBarVisible(manualBar.current === true || (nearBottom && !suppressBarHover.current));
  };

  const close = useCallback(() => {
    const presented = lastFrame.current || openingPosition.current;
    const index = images.findIndex(image => image.path === presented.path);
    onClose?.(index >= 0 ? index : Math.min(presented.index, images.length - 1));
  }, [onClose, images]);
  const viewport = { width: stageSize.width / (next ? 2 : 1), height: stageSize.height };
  const imageSize = sizeFor;
  const geometryOf = (image, pose) => pageGeometry(imageSize(image), viewport, rotationOf(image, pose),
    pose || POSE_FIT, stageSize.pixelRatio);
  const pages = [first, next].filter(Boolean).map(image => {
    const entry = entryFor(image);
    const url = localImageUrl(image.path, image, entry?.retry);
    return { image, url, entry, style: geometryOf(image, poses[image.path]).style };
  });
  const loading = pages.some(page => page.url && !page.entry?.ready);
  useLayoutEffect(() => {
    if (loading) return;
    const visible = pages.filter(page => !page.entry?.failed);
    const presented = visible.find(page => page.image === current) || visible[0];
    if (presented) {
      lastFrame.current = {
        pages,
        path: presented.image.path,
        index: presented.image === next ? safeIndex + 1 : safeIndex
      };
    }
  });
  const updatePose = (image, change) => {
    if (!image) return;
    setPoses(previous => {
      const pose = previous[image.path] || POSE_FIT;
      const nextPose = change(pose, geometryOf(image, pose));
      if (nextPose === pose) return previous;
      return { ...previous, [image.path]: { rotation: pose.rotation, ...nextPose } };
    });
  };
  const pointInPage = (point, image) => {
    if (!point) return { x: 0, y: 0 };
    const rect = stageRef.current.getBoundingClientRect();
    const offset = next && next.path === image.path ? viewport.width : 0;
    return {
      x: Math.max(0, Math.min(viewport.width, point.x - rect.left - offset)) - viewport.width / 2,
      y: Math.max(0, Math.min(viewport.height, point.y - rect.top)) - viewport.height / 2
    };
  };
  const anchoredZoom = (image, factor, point = pointer.current) => {
    updatePose(image, (pose, geometry) => {
      // Do not jump to a fixed limit if fitting a tiny or very large image went beyond it.
      const scale = factor > 1
        ? Math.min(Math.max(8, geometry.fit), geometry.scale * factor)
        : Math.max(Math.min(0.02, geometry.fit), geometry.scale * factor);
      return zoomAt(geometry, scale, pointInPage(point, image));
    });
  };
  const zoomIn = () => anchoredZoom(current, 1 + settings.zoomStep);
  const zoomOut = () => anchoredZoom(current, 1 / (1 + settings.zoomStep));
  const fitWindow = (image = current) => updatePose(image, () => POSE_FIT);
  const actualPixels = (image = current, point = pointer.current) => {
    updatePose(image, (pose, geometry) => zoomAt(geometry, 1, pointInPage(point, image), 'actual'));
  };
  const rotateBy = steps => updatePose(current, (pose) => ({
    ...pose, rotation: rotationOf(current, pose) + 90 * steps
  }));
  const imageUnderPointer = (event) => next && event.target.closest?.('[data-viewer-page="right"]') ? next : first;

  // 旧版双模：普通滚轮翻页，⌘/Ctrl+滚轮缩放。
  // Smooze 这类平滑滚动会连续发很多小 delta，所以累计到阈值再翻页，并加冷却。
  wheelHandler.current = (event) => {
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      const image = imageUnderPointer(event);
      setActivePath(image?.path);
      anchoredZoom(image, event.deltaY > 0 ? 1 / (1 + settings.zoomStep) : 1 + settings.zoomStep,
        { x: event.clientX, y: event.clientY });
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
    const image = imageUnderPointer(event);
    if (!image) return;
    const point = { x: event.clientX, y: event.clientY };
    pointer.current = point;
    const pose = poses[image.path] || POSE_FIT;
    const geometry = geometryOf(image, pose);
    if (event.detail === 1) clickSequence.current = { path: image.path, mode: pose.mode, geometry };
    clickRef.current = { time: performance.now(), ...point, active: image.path === current.path };
    dragRef.current = { image, ...point, px: geometry.x, py: geometry.y, moved: false };
    if (event.detail > 1) clearTimeout(clickTimer.current);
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

  const onMouseMove = event => {
    pointer.current = { x: event.clientX, y: event.clientY };
    const drag = dragRef.current;
    if (!drag) {
      syncNavFromStagePointer(event);
      return;
    }
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < CLICK_MAX_DISTANCE) return;
    drag.moved = true;
    clearTimeout(clickTimer.current);
    setActivePath(drag.image.path);
    setNavSide(null);
    updatePose(drag.image, pose => {
      const requested = { ...pose, x: drag.px + dx, y: drag.py + dy };
      const { x, y } = geometryOf(drag.image, requested);
      return x === pose.x && y === pose.y ? pose : { ...requested, x, y };
    });
  };

  // A short click zooms one step; give dblclick the chance to claim the gesture.
  const endDrag = (event) => {
    const drag = dragRef.current;
    const start = clickRef.current;
    dragRef.current = null;
    clickRef.current = null;
    if (!start || drag?.moved || event.button !== 0 || isControlTarget(event) || event.detail > 1) return;
    if (performance.now() - start.time >= CLICK_MAX_MS
      || Math.hypot(event.clientX - start.x, event.clientY - start.y) >= CLICK_MAX_DISTANCE) return;
    if (!start.active) return;
    const point = { x: start.x, y: start.y };
    clearTimeout(clickTimer.current);
    clickTimer.current = setTimeout(() => anchoredZoom(drag.image, 1 + settings.zoomStep, point), DOUBLE_CLICK_WAIT_MS);
  };

  const toggleActualAtPointer = (event, image) => {
    if (isControlTarget(event)) return;
    clearTimeout(clickTimer.current);
    setActivePath(image.path);
    const start = clickSequence.current?.path === image.path ? clickSequence.current : null;
    clickSequence.current = null;
    const mode = start?.mode || poses[image.path]?.mode;
    if (mode === 'actual') {
      fitWindow(image);
    } else {
      const point = pointInPage({ x: event.clientX, y: event.clientY }, image);
      updatePose(image, (_pose, geometry) => zoomAt(start?.geometry || geometry, 1, point, 'actual'));
    }
  };

  const hasSelectedInfoText = () => {
    const selection = window.getSelection();
    return Boolean(selection && !selection.isCollapsed && infoRef.current?.contains(selection.anchorNode));
  };

  const favorited = Boolean(current && lookup.imagePaths.has(current.path));
  const toggleFavorite = async () => {
    if (!current || loading) return;
    try {
      await setImageFavorite(current, currentAlbumPath, currentAlbumName, !favorited);
    } catch {
      setNotice('未能更新收藏，请重试。');
    }
  };

  const copyCurrent = useCallback(async (mode) => {
    if (!current || loading) return;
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
  }, [current, loading]);

  const revealCurrent = useCallback(async () => {
    if (!current || loading) return;
    try {
      await revealInFinder(current.path);
    } catch (error) {
      setNotice(error?.message || '无法在 Finder 中显示');
    }
  }, [current, loading]);


  const isTop = useUILayer('viewer', { active: Boolean(current), onClose: close });
  useEffect(() => {
    const onZoomCommand = (event) => {
      if (!isTop()) return;
      const actions = keyActionsRef.current;
      const command = event.detail?.command;
      if (command === 'zoom-in') {
        actions.zoomIn();
      } else if (command === 'zoom-out') {
        actions.zoomOut();
      } else if (command === 'zoom-reset') {
        actions.fitWindow();
      } else if (command === 'zoom-actual') {
        actions.actualPixels();
      }
    };
    const onCopyCommand = () => {
      if (!isTop()) return;
      if (keyActionsRef.current.hasSelectedInfoText()) document.execCommand?.('copy');
      else keyActionsRef.current.copyCurrent('file');
    };
    const onCopyPathCommand = () => {
      if (isTop()) keyActionsRef.current.copyCurrent('path');
    };
    const closeTop = () => { if (isTop()) close(); };
    window.addEventListener('pav:close-viewer', closeTop);
    window.addEventListener('pav:viewer-zoom', onZoomCommand);
    window.addEventListener('pav:copy-image', onCopyCommand);
    window.addEventListener('pav:copy-image-path', onCopyPathCommand);
    return () => {
      window.removeEventListener('pav:close-viewer', closeTop);
      window.removeEventListener('pav:viewer-zoom', onZoomCommand);
      window.removeEventListener('pav:copy-image', onCopyCommand);
      window.removeEventListener('pav:copy-image-path', onCopyPathCommand);
    };
  }, [close, isTop]);

  const deleteCurrent = async () => {
    if (!current || loading || trashInProgress.current) return;
    const target = current;
    const { path, name } = target;
    const confirmedTarget = imageTrashTarget(target);
    trashInProgress.current = true;
    try {
      if (!await confirmAction(`将「${name || path.split(/[\\/]/).pop()}」移到废纸篓？`, { confirmLabel: '移到废纸篓' })) return;
      const result = await trashImage(confirmedTarget);
      if (!result?.success) throw new Error(result?.error || '移到废纸篓失败');
    } catch (error) {
      setNotice(error?.message || '移到废纸篓失败');
      return;
    } finally {
      trashInProgress.current = false;
    }
    const nextCandidate = images[activeIndex + 1] || images[activeIndex - 1] || null;
    if (pendingAdvanceRef.current?.path === path) pendingAdvanceRef.current = null;
    onDeleted?.(target);
    setActivePath(previous => previous === path ? null : previous);
    if (images.length <= 1) {
      if (viewerRef.current) onClose?.(-1);
      return;
    }
    setPosition((previous) => previous.path === path
      ? { index: Math.min(safeIndex, images.length - 2), path: nextCandidate?.path }
      : previous);
  };

  // 查看器键位：用 ref 保持最新回调，避免拖图/移动鼠标时反复重绑 window 监听。
  const keyActionsRef = useRef(null);
  keyActionsRef.current = {
    close, go, infoOpen, copyCurrent, rotateBy, barVisible, toggleDualPage,
    zoomIn, zoomOut, fitWindow, actualPixels, toggleFavorite, revealCurrent, deleteCurrent, hasSelectedInfoText,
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
      await requestPage({ target });
    }
  };

  useEffect(() => {
    const onKey = (event) => {
      const viewer = viewerRef.current;
      if (!viewer || !isTop() || isHandledKey(event)) return;
      const actions = keyActionsRef.current;
      const { key } = event;
      const lower = key.toLowerCase();

      if (key === 'Tab' && !event.metaKey && !event.ctrlKey && !event.altKey) {
        const buttons = [...viewer.querySelectorAll('button:not(:disabled)')]
          .filter((button) => !button.closest('[aria-hidden="true"]'));
        const index = buttons.indexOf(document.activeElement);
        const next = event.shiftKey
          ? (index <= 0 ? buttons.length - 1 : index - 1)
          : (index + 1) % buttons.length;
        event.preventDefault();
        (buttons[next] || viewer).focus();
        return;
      }
      if (isEditable(event.target) || isEditable(document.activeElement)) return;
      if (isTrashKey(event)) {
        event.preventDefault();
        if (!event.repeat) void actions.deleteCurrent();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
        if (lower === 'w') {
          event.preventDefault();
          if (!event.repeat) actions.close();
        } else if (lower === 'c' && !actions.hasSelectedInfoText()) {
          event.preventDefault();
          actions.copyCurrent('file');
        } else if (key === '=' || key === '-') {
          event.preventDefault();
          if (key === '=') actions.zoomIn();
          else actions.zoomOut();
        } else if (key === '0' || key === '1') {
          event.preventDefault();
          if (key === '0') actions.fitWindow();
          else actions.actualPixels();
        }
        return;
      }
      if (!isPlainKey(event) && !((key === '+' || key === '_') && event.shiftKey
        && !event.metaKey && !event.ctrlKey && !event.altKey)) return;

      if (key === 'Escape') {
        if (!event.repeat) {
          if (actions.infoOpen) setInfoOpen(false);
          else actions.close();
        }
      } else if (key === ' ' && !isKeyboardControl(event.target) && !isKeyboardControl(document.activeElement)) {
        if (!event.repeat) actions.close();
      } else if (key === 'ArrowLeft' || lower === 'a') {
        actions.go(-1);
      } else if (key === 'ArrowRight' || lower === 'd') {
        actions.go(1);
      } else if (key === '+' || key === '=') {
        actions.zoomIn();
      } else if (key === '-' || key === '_') {
        actions.zoomOut();
      } else if (lower === 'i' && !event.repeat) {
        setInfoOpen((value) => !value);
      } else if (lower === 'v' && !event.repeat) {
        actions.toggleDualPage();
      } else if (lower === 'f' && !event.repeat) {
        toggleWindowFullscreen();
      } else if (lower === 'e') {
        actions.rotateBy(1);
      } else if (lower === 'q') {
        actions.rotateBy(-1);
      } else if (lower === 'r' && !event.repeat) {
        actions.randomImage();
      } else if ((lower === 'c' || lower === 'l') && !event.repeat) {
        actions.toggleFavorite();
      } else if (lower === 't' && !event.repeat) {
        const visible = !actions.barVisible;
        manualBar.current = visible;
        suppressBarHover.current = !visible;
        setBarVisible(visible);
      } else if (lower === 'o' && !event.repeat) {
        actions.revealCurrent();
      } else {
        return;
      }
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isTop]);

  if (!current) return null;

  const pose = poses[current.path] || POSE_FIT;
  const geometry = geometryOf(current, pose);
  const details = metadata?.path === current.path ? metadata : null;
  const naturalSize = details?.width && details?.height ? details : imageSize(current);
  const exifFields = [
    ['格式', details?.format?.toUpperCase()], ['颜色空间', details?.space === 'srgb' ? 'sRGB' : details?.space],
    ['原始方向', EXIF_ORIENTATIONS[details?.orientation]],
    ['拍摄时间', details?.capturedAt], ['相机', details?.camera], ['镜头', details?.lens],
    ['焦距', details?.focalLength ? `${Number(details.focalLength.toFixed(1))} mm` : null],
    ['光圈', details?.aperture ? `ƒ/${Number(details.aperture.toFixed(2))}` : null],
    ['快门', details?.exposure ? `${details.exposure.join('/')} 秒` : null], ['ISO', details?.iso]
  ];

  return (
    <div
      className="viewer"
      role="dialog"
      aria-modal="true"
      data-viewer-dialog="true"
      tabIndex={-1}
      ref={viewerRef}
      aria-label="大图查看器"
      onMouseMove={syncBarFromPointer}
      onMouseLeave={() => {
        suppressBarHover.current = false;
        setBarVisible(manualBar.current === true);
        setNavSide(null);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <div className="viewer-top">
        <button className="icon-button" type="button" aria-label="关闭" title="关闭查看器（Esc）"
          onClick={close}><ChevronLeftIcon /></button>
        <div className="viewer-title" title={currentAlbumPath}>
          {current.name} <span>· {activeIndex + 1}{next && !activeRight ? `–${safeIndex + 2}` : ''} / {displayTotal}</span>
        </div>
        <div className="viewer-top-right">
          <button className={`icon-button${infoOpen ? ' active' : ''}`} type="button" aria-label="图片信息"
            title="图片信息（i）" aria-pressed={infoOpen}
            onClick={() => setInfoOpen((value) => !value)}><InfoIcon /></button>
          <button className={`icon-button favorite-toggle${favorited ? ' favorited' : ''}`} type="button" aria-label="收藏"
            title={favorited ? '取消收藏' : '收藏这张图片'}
            aria-pressed={favorited} disabled={loading} onClick={toggleFavorite}><HeartIcon /></button>
        </div>
      </div>

      <div
        className="viewer-stage"
        ref={stageRef}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={endDrag}
        onMouseLeave={() => {
          setNavSide(null);
          dragRef.current = null;
          clickRef.current = null;
        }}
        style={{ marginRight: infoOpen ? 'min(300px, 42vw)' : 0 }}
      >
        {loading && lastFrame.current ? (
          <div className="viewer-pages viewer-previous" aria-hidden="true">
            {lastFrame.current.pages.map(page => (
              <div className="viewer-pane" key={page.image.path}>
                {!page.entry?.failed && page.url ? <img src={page.url} alt="" style={page.style} draggable={false} /> : null}
              </div>
            ))}
          </div>
        ) : null}
        <div className={`viewer-pages${next ? ' viewer-pair' : ''}${loading ? ' loading' : ''}`}>
          {pages.map(({ image, url, entry, style }, index) => (
            <div key={image.path} data-viewer-page={index === 0 ? 'left' : 'right'}
              className={`viewer-pane${next && current === image ? ' active' : ''}`}
              onClick={event => {
                if (!isControlTarget(event)) setActivePath(image.path);
              }}
              onDoubleClick={event => toggleActualAtPointer(event, image)}>
              {entry?.failed ? (
                <div className="viewer-broken" role="status">
                  <div>这张图片无法解码。</div>
                  {!next ? (
                    safeIndex < images.length - 1 || hasMore
                      ? <button className="btn-primary" type="button" onClick={() => go(1)}>看下一张</button>
                      : <button className="btn-primary" type="button" onClick={close}>关闭查看器</button>
                  ) : null}
                </div>
              ) : (
                <img key={url} className="viewer-image" src={url || undefined} alt={image.name}
                  style={style} draggable={false}
                  onLoad={event => complete(image, event.currentTarget)}
                  onError={() => decodeFailed(image)} />
              )}
            </div>
          ))}
        </div>
        {loading ? <div className="viewer-loading" role="status">正在加载…</div> : null}
        {pageError?.path === first?.path && pageError?.dual === dual ? (
          <div className="viewer-page-error" role="alert">
            <span>加载后续图片失败</span>
            <button className="btn-primary" type="button" onClick={() => void requestPage({
              target: pageError.step ? safeIndex + pageError.step : pageError.target,
              step: pageError.step
            })}>重试</button>
          </div>
        ) : null}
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
        <aside className="viewer-info" ref={infoRef}>
          <div className="vi-head">图片信息</div>
          <dl>
            <dt>文件名</dt><dd>{current.name}</dd>
            <dt>所属</dt><dd>{currentAlbumName || title || '—'}</dd>
            <dt>大小</dt><dd>{formatSize(current.size)}</dd>
            <dt>尺寸</dt><dd>{naturalSize ? `${naturalSize.width} × ${naturalSize.height}` : '—'}</dd>
            <dt>修改时间</dt><dd>{formatDate(current.lastModified || current.mtimeMs)}</dd>
            <dt>序号</dt><dd>{activeIndex + 1} / {displayTotal}</dd>
            <dt>位置</dt><dd className="path">{currentAlbumPath}</dd>
            <dt>完整路径</dt><dd className="path">{current.path}
              <button className="icon-button vi-copy" type="button" aria-label="复制完整路径"
                title="复制完整路径" disabled={loading} onClick={() => copyCurrent('path')}><CopyPathIcon /></button>
            </dd>
            {exifFields.map(([label, value]) => value ? (
              <React.Fragment key={label}><dt>{label}</dt><dd>{value}</dd></React.Fragment>
            ) : null)}
          </dl>
        </aside>
      ) : null}

      <div ref={barRef} aria-hidden={barVisible ? undefined : true} className={`viewer-bar${barVisible ? '' : ' hidden'}`}>
        <button className="icon-button" type="button" aria-label="缩小" title="缩小（- 或 ⌘滚轮）" onClick={zoomOut}>−</button>
        <span className="viewer-zoom">{pose.mode === 'fit' ? '适应' : `${Math.round(geometry.scale * 100)}%`}</span>
        <button className="icon-button" type="button" aria-label="放大" title="放大（+、⌘滚轮或单击图片）" onClick={zoomIn}>＋</button>
        <span className="viewer-sep" />
        <button className="icon-button" type="button" aria-label="旋转" title="旋转 90°（E / Q）" onClick={() => rotateBy(1)}><RotateIcon /></button>
        <button className={`icon-button${dual ? ' active' : ''}`} type="button" aria-label="双页" title="双页查看（V）" aria-pressed={dual}
          onClick={toggleDualPage}><DualPageIcon /></button>
        <button className="icon-button" type="button" aria-label="适应窗口" title="适应窗口（⌘0）"
          onClick={() => fitWindow()}><FitIcon /></button>
        <button className="icon-button" type="button" aria-label="实际像素"
          title="实际像素 1:1（⌘1 或双击图片）" onClick={() => actualPixels()}>1:1</button>
        <button className="icon-button" type="button" aria-label="全屏" title="进入 / 退出全屏（F）" aria-pressed={fullscreen} onClick={toggleWindowFullscreen}><FullscreenIcon /></button>
        <span className="viewer-sep" />
        <button className="icon-button" type="button" aria-label="复制文件" title="复制原始文件，可粘贴到 Finder（⌘C）" disabled={loading} onClick={() => copyCurrent('file')}><CopyIcon /></button>
        <button className="icon-button" type="button" aria-label="复制路径" title="复制完整路径（⌥⌘C）" disabled={loading} onClick={() => copyCurrent('path')}><CopyPathIcon /></button>
        <button className="icon-button" type="button" aria-label="在 Finder 中显示" title="在访达中显示这张图" disabled={loading} onClick={revealCurrent}><RevealIcon /></button>
        <span className="viewer-spacer" />
        <button className="icon-button danger" type="button" aria-label="移到废纸篓" title="移到废纸篓（Del / ⌘⌫，需确认）" disabled={loading} onClick={deleteCurrent}><TrashIcon /></button>
      </div>
      {notice ? <div className="viewer-toast" role="status">{notice}</div> : null}
    </div>
  );
}
