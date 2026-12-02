import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import PageHeader from '../../shell/PageHeader';
import useBreakpoint, { isNarrowBreakpoint } from '../../hooks/useBreakpoint';
import Thumb from '../../components/Thumb';
import GridCard from '../../components/GridCard';
import ImageViewer from '../../components/ImageViewer';
import { HeartIcon, FolderIcon, ImageIcon } from '../../icons';
import { inspectFavorites, loadFavorites, subscribeFavorites, undoFavoriteRepair } from '../../data/favorites';
import { invoke, CHANNELS } from '../../data/ipc';
import FavoriteRepairDialog, { favoriteKey, RepairResult } from './FavoriteRepairDialog';
import './favorites.css';
import { getRootPathFlavor } from '../../../common/path-codec';

function coverSamples(item) {
  if (Array.isArray(item.previewSamples) && item.previewSamples.length > 0) return item.previewSamples;
  if (Array.isArray(item.previewImages) && item.previewImages.length > 0) {
    return item.previewImages.map((preview) => preview.path).filter(Boolean);
  }
  return [];
}

function locationBadge(location) {
  if (location?.status === 'missing') return '位置已失效';
  if (location?.status === 'offline') {
    return location.reason === 'volume-unavailable' ? '磁盘未连接' : '暂不可读';
  }
  return null;
}

function LocationBadge({ location }) {
  const text = locationBadge(location);
  return text ? <span className="fav-location-badge" data-status={location.status}>{text}</span> : null;
}

function updateInspection(previous, version, checkedRows, order, partial = false) {
  if (previous?.version > version) return previous;
  const recent = previous?.version === version ? previous.items : new Map();
  const items = partial ? new Map(recent) : new Map();
  for (const row of checkedRows) {
    const key = favoriteKey(row);
    if ((recent.get(key)?.order ?? 0) <= order) items.set(key, { ...row, order });
  }
  if (!partial) {
    for (const [key, row] of recent) {
      if (row.order > order) items.set(key, row);
    }
  }
  return { version, items };
}

function FavoriteCover({ samples, location, image = false }) {
  const taken = samples.slice(0, 4);
  return (
    <>
      {taken.length === 0 ? (
        <div className="fav-noCover">{image ? <ImageIcon /> : <FolderIcon />}</div>
      ) : (
        <div className={`collage${taken.length === 1 ? ' single' : ''}`}>
          {taken.map((sample) => (
            <div key={sample} className="fav-tile"><Thumb absolutePath={sample} /></div>
          ))}
        </div>
      )}
      <LocationBadge location={location} />
    </>
  );
}

function withAlbumDetails(image) {
  const imagePath = image.path || '';
  const isWindowsPath = getRootPathFlavor(imagePath) === 'win32';
  const portablePath = isWindowsPath
    ? imagePath.replace(/\\/g, '/')
    : imagePath;
  const separator = portablePath.lastIndexOf('/');
  const isDriveRoot = isWindowsPath && separator === 2;
  // Use the current image location; saved albumPath can be stale after source relocation.
  const albumPath = separator < 0
    ? image.albumPath
    : portablePath.slice(0, separator === 0 || isDriveRoot ? separator + 1 : separator);
  const directoryName = albumPath?.split('/').filter(Boolean).pop();
  return { ...image, albumPath, albumName: image.albumName || directoryName || albumPath };
}

export default function FavoritesPage({ onOpenFolder, viewMode = 'grid' }) {
  const breakpoint = useBreakpoint();
  const compactHeader = isNarrowBreakpoint(breakpoint);
  const [data, setData] = useState(null);
  const [tab, setTab] = useState('folders');
  const [sortKey, setSortKey] = useState(() => window.localStorage.getItem('pav.favsort.field') || 'addedAt');
  const [sortDir, setSortDir] = useState(() => window.localStorage.getItem('pav.favsort.dir') || 'desc');
  const [error, setError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [viewerSelection, setViewerSelection] = useState(null);
  const [viewedKey, setViewedKey] = useState('');
  const photoScroll = useRef(null);
  const [inspection, setInspection] = useState(null);
  const inspectionOrder = useRef(0);
  const lastImageOpen = useRef(0);
  const latestVersion = useRef(null);
  const [locationNotice, setLocationNotice] = useState('');
  const [repairTarget, setRepairTarget] = useState(null);
  const [repairResult, setRepairResult] = useState(null);
  const [undoBusy, setUndoBusy] = useState(false);

  useEffect(() => {
    window.localStorage.setItem('pav.favsort.field', sortKey);
    window.localStorage.setItem('pav.favsort.dir', sortDir);
  }, [sortKey, sortDir]);

  const applyFavorites = useCallback((next) => {
    setData((current) => (next && (next.version ?? 0) >= (current?.version ?? 0) ? next : current));
  }, []);

  useEffect(() => {
    let alive = true;
    loadFavorites()
      .then((value) => {
        if (!value) throw new Error('Missing favorites response');
        if (alive) applyFavorites(value);
      })
      .catch(() => { if (alive) setError(true); });
    const unsubscribe = subscribeFavorites(applyFavorites);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [applyFavorites, loadAttempt]);

  const version = data ? (data.version ?? 0) : null;
  useLayoutEffect(() => { latestVersion.current = version; }, [version]);
  useEffect(() => {
    if (version === null) return undefined;
    let request = 0;
    const refresh = async () => {
      const current = ++request;
      const order = ++inspectionOrder.current;
      try {
        const result = await inspectFavorites();
        if (current !== request) return;
        const items = Array.isArray(result?.items) ? result.items : [];
        setInspection((previous) => updateInspection(previous, result?.version ?? version, items, order));
      } catch {
        // A failed check is not evidence of a broken link or an offline disk.
      }
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      request += 1;
      window.removeEventListener('focus', refresh);
    };
  }, [version]);

  useEffect(() => () => { lastImageOpen.current += 1; }, []);

  const locationOf = (item, collection) => inspection?.items.get(favoriteKey({ collection, id: item.id }));
  const missingCount = inspection?.version === version
    ? [...inspection.items.values()].filter((item) => item.status === 'missing').length
    : 0;

  const imageSortKey = sortKey === 'imageCount' ? 'addedAt' : sortKey;
  const compare = (field, left, right) => {
    const sign = sortDir === 'asc' ? 1 : -1;
    if (field === 'name') {
      return sign * String(left.name ?? '').localeCompare(String(right.name ?? ''), 'zh-Hans-CN', { numeric: true });
    }
    if (field === 'imageCount') {
      return sign * ((Number(left.imageCount) || 0) - (Number(right.imageCount) || 0));
    }
    return sign * ((Number(left.addedAt) || 0) - (Number(right.addedAt) || 0));
  };

  const folders = useMemo(() => {
    const items = ['folders', 'albums'].flatMap((collection) =>
      (data?.[collection] || []).map((item) => ({ item, collection })));
    return items.sort((left, right) => compare(sortKey, left.item, right.item));
  }, [data, sortKey, sortDir]);

  const images = useMemo(
    () => (data?.images || []).slice().sort((left, right) => compare(imageSortKey, left, right)),
    [data, imageSortKey, sortDir]
  );

  // 收藏记录可能落在 folders 或 albums（kind 只影响分组），取消时按 id/路径在三组里都删。
  const removeItem = async (item) => {
    if (!data) return;
    const matches = (entry) => (item.id && entry.id === item.id) || entry.path === item.path;
    setError('');
    let snapshot = data;
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const next = {
          ...snapshot,
          folders: (snapshot.folders || []).filter((entry) => !matches(entry)),
          albums: (snapshot.albums || []).filter((entry) => !matches(entry)),
          images: (snapshot.images || []).filter((entry) => !matches(entry))
        };
        if (['folders', 'albums', 'images'].every((key) => next[key].length === (snapshot[key]?.length || 0))) return;
        const result = await invoke(CHANNELS.SAVE_FAVORITES, next, snapshot.version);
        if (result?.success) {
          applyFavorites(await loadFavorites());
          return;
        }
        if (!result?.conflict) throw new Error(result?.error || '取消收藏失败');
        snapshot = await loadFavorites();
        applyFavorites(snapshot);
      }
      setError('收藏已更新，请重试取消收藏');
    } catch (reason) {
      setError(reason?.message || '取消收藏失败');
    }
  };

  const onImageDeleted = ({ id, path }) => {
    const matches = (image) => (id != null && image.id === id) || image.path === path;
    setData((current) => {
      if (!current?.images?.some(matches)) return current;
      return { ...current, images: current.images.filter((image) => !matches(image)) };
    });
  };

  const viewableImages = images.flatMap((image) => {
    const location = locationOf(image, 'images');
    const path = location?.path || image.path;
    if (!path || locationBadge(location) || (inspection?.version !== version && path !== image.path)) return [];
    return [withAlbumDetails({ ...image, path })];
  });
  const selectedImageIndex = viewableImages.findIndex((image) => viewerSelection?.id != null
    ? image.id === viewerSelection.id
    : image.path === viewerSelection?.path);

  useEffect(() => {
    if (!viewerSelection || viewableImages.length > 0) return;
    setViewerSelection(null);
  }, [viewerSelection, viewableImages.length]);

  const closeViewer = (lastIndex) => {
    const image = viewableImages[lastIndex];
    setViewerSelection(null);
    setViewedKey(image?.id || image?.path || '');
  };

  useLayoutEffect(() => {
    if (viewerSelection || !viewedKey || !photoScroll.current) return;
    const card = [...photoScroll.current.querySelectorAll('[data-key]')]
      .find((element) => element.dataset.key === String(viewedKey));
    card?.scrollIntoView?.({ block: 'nearest' });
  }, [viewerSelection, viewedKey, viewMode]);

  function openRepair(target) {
    lastImageOpen.current += 1;
    setLocationNotice('');
    setRepairTarget(target);
  }

  function handleUnavailable(item, collection, location) {
    if (location?.status === 'missing') {
      openRepair({ collection, id: item.id });
    } else if (location?.status === 'offline') {
      setLocationNotice(`${locationBadge(location)}，请恢复访问后再打开。`);
    } else {
      return false;
    }
    return true;
  }

  async function openFolder(item, collection) {
    setLocationNotice('');
    if (inspection?.version === version && handleUnavailable(item, collection, locationOf(item, collection))) return;
    try {
      await onOpenFolder?.(item, collection);
    } catch (reason) {
      setLocationNotice(reason?.message || '收藏位置暂不可用，请重试');
    }
  }

  async function openImage(item) {
    setLocationNotice('');
    const request = ++lastImageOpen.current;
    const order = ++inspectionOrder.current;
    try {
      const response = await inspectFavorites({ collection: 'images', id: item.id });
      if (request !== lastImageOpen.current) return;
      const inspectedVersion = response?.version ?? version;
      if (latestVersion.current !== inspectedVersion) {
        setLocationNotice('收藏已更新，请重新打开。');
        return;
      }
      const location = response?.items?.find((entry) => entry.collection === 'images' && entry.id === item.id);
      if (!location && response?.version !== undefined) {
        setLocationNotice('找不到这条收藏，请刷新后重试。');
        return;
      }
      if (location) setInspection((previous) => updateInspection(previous, inspectedVersion, [location], order, true));
      if (handleUnavailable(item, 'images', location || locationOf(item, 'images'))) return;
      if (location?.path || item.path) setViewerSelection({ id: item.id, path: location?.path || item.path });
    } catch (reason) {
      if (request === lastImageOpen.current) setLocationNotice(reason?.message || '无法检查图片位置，请重试');
    }
  }

  function refreshAfterRepair(response) {
    if (response.data) {
      applyFavorites(response.data);
    } else {
      loadFavorites().then(applyFavorites).catch(() => setLocationNotice('未能重新读取收藏，请重试。'));
    }
  }

  function onRepairApplied(response, count) {
    refreshAfterRepair(response);
    setRepairTarget(null);
    setRepairResult({ message: `已修复 ${response.appliedCount ?? count} 个收藏位置`, batchId: response.batchId });
  }

  async function undoRepair() {
    setUndoBusy(true);
    try {
      const result = await undoFavoriteRepair({ batchId: repairResult.batchId });
      if (!result?.success) throw new Error(result?.error || '无法撤销修复');
      refreshAfterRepair(result);
      const skipped = result.skippedCount > 0 ? `，${result.skippedCount} 项后来已变更，未动` : '';
      setRepairResult({ message: `已撤销 ${result.restoredCount ?? 0} 个收藏位置的修复${skipped}` });
    } catch (reason) {
      setRepairResult((last) => ({ ...last, message: reason?.message || '无法撤销修复' }));
    } finally {
      setUndoBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        variant={compactHeader ? 'compact' : 'inline'}
        title="我的收藏"
        controls={data ? (
          <>
            <select className="ctrl-select" aria-label="排序" value={tab === 'folders' ? sortKey : imageSortKey}
              onChange={(event) => setSortKey(event.target.value)}>
              <option value="addedAt">收藏时间</option>
              <option value="name">名称</option>
              {tab === 'folders' ? <option value="imageCount">张数</option> : null}
            </select>
            <button
              className="icon-button"
              type="button"
              aria-label={sortDir === 'asc' ? '升序，点击改为降序' : '降序，点击改为升序'}
              aria-pressed={sortDir === 'desc'}
              onClick={() => setSortDir((value) => (value === 'asc' ? 'desc' : 'asc'))}
            >
              {sortDir === 'asc' ? '↑' : '↓'}
            </button>
            {missingCount > 0 ? (
              <button className="status-pill" type="button" onClick={() => openRepair({})}>
                修复 {missingCount} 项失效
              </button>
            ) : null}
          </>
        ) : null}
      />
      <div className="folder-body">
        {!data ? (
          error ? <div className="folder-state error" role="alert">
            <div>读取收藏失败</div>
            <button type="button" className="btn-primary" onClick={() => {
              setError(false);
              setLoadAttempt(attempt => attempt + 1);
            }}>重试</button>
          </div> : <div className="folder-state" role="status">读取中…</div>
        ) : <>
          <div className="fav-tabs">
            <button type="button" aria-pressed={tab === 'folders'} className={tab === 'folders' ? 'on' : ''} onClick={() => setTab('folders')}>
              相册与套图 {folders.length}
            </button>
            <button type="button" aria-pressed={tab === 'images'} className={tab === 'images' ? 'on' : ''} onClick={() => setTab('images')}>
              单张图片 {images.length}
            </button>
          </div>
          {locationNotice ? <div className="fav-feedback" role="status">{locationNotice}</div> : null}
          {repairResult ? (
            <div className="fav-feedback"><RepairResult result={repairResult} undoBusy={undoBusy} onUndo={undoRepair} /></div>
          ) : null}

          {tab === 'folders' ? (
            folders.length === 0 ? (
              <div className="folder-state">
                <div>还没有收藏相册或套图。</div>
                <div className="fav-empty-hint">在文件夹或套图上点心形即可收藏。</div>
              </div>
            ) : viewMode === 'grid' ? (
              <div className="fav-scroll">
                <div className="card-grid">
                  {folders.map(({ item, collection }) => {
                    const location = locationOf(item, collection);
                    const samples = locationBadge(location) || (location?.path && location.path !== item.path)
                      ? [] : coverSamples(item);
                    const single = item.kind === 'photoSet' || item.kind === 'album';
                    return (
                      <GridCard
                        key={favoriteKey({ collection, id: item.id })}
                        dataKey={item.id}
                        name={item.name}
                        meta={`${item.cosSetId ? 'Cos 套图' : '文件夹'}${Number.isFinite(item.imageCount) ? ` · ${item.imageCount} 张` : ''}`}
                        cover={<FavoriteCover samples={single ? samples.slice(0, 1) : samples} location={location} />}
                        favorited
                        onToggleFavorite={() => removeItem(item)}
                        onClick={() => openFolder(item, collection)}
                      />
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="fav-scroll">
                <div className="fav-list">
                  <div className="fav-list-head">
                    <div>名称</div><div>类型</div><div>张数</div><div>收藏时间</div><div />
                  </div>
                  {folders.map(({ item, collection }) => (
                    <div className="fav-row" key={favoriteKey({ collection, id: item.id })} onDoubleClick={() => openFolder(item, collection)}>
                      <div className="fav-row-name">
                        <FolderIcon />
                        <span className="fav-row-title">{item.name}</span>
                        <LocationBadge location={locationOf(item, collection)} />
                      </div>
                      <div>{item.cosSetId ? 'Cos 套图' : '文件夹'}</div>
                      <div>{Number.isFinite(item.imageCount) ? item.imageCount : '—'}</div>
                      <div>{item.addedAt ? new Date(item.addedAt).toLocaleDateString('zh-CN') : '—'}</div>
                      <button className="fav-heart" type="button" aria-label="取消收藏"
                        onClick={() => removeItem(item)}>
                        <HeartIcon />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )
          ) : (
            images.length === 0 ? (
              <div className="folder-state">
                <div>还没有收藏图片。</div>
                <div className="fav-empty-hint">在图片上或大图查看器里点心形即可收藏。</div>
              </div>
            ) : viewMode === 'grid' ? (
              <div className="fav-scroll" ref={photoScroll}>
                <div className="card-grid">
                  {images.map((image) => {
                    const location = locationOf(image, 'images');
                    const path = locationBadge(location) ? null : (location?.path || image.path);
                    return (
                      <GridCard
                        key={image.id || image.path}
                        dataKey={image.id || image.path}
                        selected={viewedKey === (image.id || image.path)}
                        name={image.name}
                        meta={image.albumName || '图片'}
                        cover={path ? <Thumb absolutePath={path} /> : <FavoriteCover samples={[]} location={location} image />}
                        favorited
                        onToggleFavorite={() => removeItem(image)}
                        onClick={() => openImage(image)}
                      />
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="fav-scroll" ref={photoScroll}>
                <div className="fav-list">
                  <div className="fav-list-head">
                    <div>名称</div><div>类型</div><div>大小</div><div>收藏时间</div><div />
                  </div>
                  {images.map((image) => {
                    const location = locationOf(image, 'images');
                    const path = locationBadge(location) ? null : (location?.path || image.path);
                    return (
                      <div className={`fav-row${viewedKey === (image.id || image.path) ? ' selected' : ''}`}
                        key={image.id || image.path} data-key={image.id || image.path} onDoubleClick={() => openImage(image)}>
                        <div className="fav-row-name">
                          {path ? <Thumb absolutePath={path} className="fav-row-thumb" /> : <ImageIcon />}
                          <span className="fav-row-title">{image.name}</span>
                          <LocationBadge location={location} />
                        </div>
                        <div>{image.albumName || '图片'}</div>
                        <div>{Number.isFinite(image.size) && image.size > 0 ? `${Math.round(image.size / 1024)} KB` : '—'}</div>
                        <div>{image.addedAt ? new Date(image.addedAt).toLocaleDateString('zh-CN') : '—'}</div>
                        <button className="fav-heart" type="button" aria-label="取消收藏"
                          onClick={() => removeItem(image)}>
                          <HeartIcon />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )
          )}
        </>}
      </div>
      {viewerSelection && viewableImages.length > 0 ? (
        <ImageViewer
          images={viewableImages}
          initialIndex={Math.max(0, selectedImageIndex)}
          title="图片收藏"
          onClose={closeViewer}
          onDeleted={onImageDeleted}
        />
      ) : null}
      {repairTarget ? (
        <FavoriteRepairDialog
          target={repairTarget}
          onApplied={onRepairApplied}
          onClose={() => setRepairTarget(null)}
        />
      ) : null}
    </>
  );
}
