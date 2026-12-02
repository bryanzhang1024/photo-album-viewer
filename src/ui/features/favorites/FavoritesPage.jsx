import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import PageHeader from '../../shell/PageHeader';
import useBreakpoint, { isNarrowBreakpoint } from '../../hooks/useBreakpoint';
import Thumb from '../../components/Thumb';
import GridCard from '../../components/GridCard';
import VirtualGrid from '../../components/VirtualGrid';
import Menu from '../../components/Menu';
import StatusBar from '../../shell/StatusBar';
import FavoritesList from './FavoritesList';
import useImageMultiSelection from '../../hooks/useImageMultiSelection';
import useMenuCapabilities from '../../hooks/useMenuCapabilities';
import { formatFileSize } from '../../data/files';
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
  const [jump, setJump] = useState(null);
  const [menu, setMenu] = useState(null);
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
  const folderSortKey = sortKey === 'size' ? 'addedAt' : sortKey;
  const compare = (field, left, right) => {
    const sign = sortDir === 'asc' ? 1 : -1;
    if (field === 'name') {
      return sign * String(left.name ?? '').localeCompare(String(right.name ?? ''), 'zh-Hans-CN', { numeric: true });
    }
    return sign * ((Number(left[field]) || 0) - (Number(right[field]) || 0));
  };

  const folders = useMemo(() => {
    const items = ['folders', 'albums'].flatMap((collection) =>
      (data?.[collection] || []).map((item) => ({ item, collection, key: favoriteKey({ collection, id: item.id || item.path }) })));
    return items.sort((left, right) => compare(folderSortKey, left.item, right.item));
  }, [data, folderSortKey, sortDir]);

  const images = useMemo(
    () => (data?.images || []).slice().sort((left, right) => compare(imageSortKey, left, right)),
    [data, imageSortKey, sortDir]
  );

  // 收藏记录可能落在 folders 或 albums（kind 只影响分组），取消时按 id/路径在三组里都删。
  const removeItems = async (items, imageOnly = false) => {
    if (!data || !items.length) return;
    const ids = new Set(items.map(item => item.id).filter(Boolean));
    const paths = new Set(items.map(item => item.path).filter(Boolean));
    const keep = entry => !ids.has(entry.id) && !paths.has(entry.path);
    setLocationNotice('');
    let snapshot = data;
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const next = {
          ...snapshot,
          folders: imageOnly ? snapshot.folders : (snapshot.folders || []).filter(keep),
          albums: imageOnly ? snapshot.albums : (snapshot.albums || []).filter(keep),
          images: (snapshot.images || []).filter(keep)
        };
        if (['folders', 'albums', 'images'].every((key) => (next[key]?.length || 0) === (snapshot[key]?.length || 0))) return;
        const result = await invoke(CHANNELS.SAVE_FAVORITES, next, snapshot.version);
        if (result?.success) {
          applyFavorites(await loadFavorites());
          return;
        }
        if (!result?.conflict) throw new Error(result?.error || '取消收藏失败');
        snapshot = await loadFavorites();
        applyFavorites(snapshot);
      }
      setLocationNotice('收藏已更新，请重试取消收藏');
    } catch (reason) {
      setLocationNotice(reason?.message || '取消收藏失败');
    }
  };

  const onImageDeleted = ({ id, path }) => {
    const matches = (image) => (id != null && image.id === id) || image.path === path;
    setData((current) => {
      if (!current?.images?.some(matches)) return current;
      return { ...current, images: current.images.filter((image) => !matches(image)) };
    });
  };

  const imageRows = useMemo(() => images.map(item => ({
    item, collection: 'images', key: item.id || item.path,
    path: inspection?.version === version ? locationOf(item, 'images')?.path || item.path : item.path
  })), [images, inspection, version]);
  const viewableImages = useMemo(() => imageRows.flatMap(({ item, path }) => (
    path && !locationBadge(locationOf(item, 'images')) ? [withAlbumDetails({ ...item, path })] : []
  )), [imageRows, inspection]);
  const multi = useImageMultiSelection({
    items: imageRows,
    scopeKey: tab,
    fallbackKey: viewedKey,
    enabled: tab === 'images' && !viewerSelection && !menu && !repairTarget
  });
  useMenuCapabilities({ copyPath: tab === 'images' && Boolean(multi.actionItems.length) });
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
    const key = image?.id || image?.path || '';
    setViewedKey(key);
    const index = imageRows.findIndex(row => row.key === key);
    setJump(index < 0 ? null : { index, align: 'nearest' });
  };

  const previousView = useRef(viewMode);
  useLayoutEffect(() => {
    if (previousView.current === viewMode) return;
    previousView.current = viewMode;
    const index = imageRows.findIndex(row => row.key === multi.actionItems[0]?.key);
    setJump(index < 0 ? null : { index, align: 'nearest' });
  }, [imageRows, multi.actionItems, viewMode]);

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

  const photoTab = tab === 'images';
  const rows = photoTab ? imageRows : folders;
  const currentSort = photoTab ? imageSortKey : folderSortKey;
  const openRow = ({ item, collection }) => photoTab ? openImage(item) : openFolder(item, collection);
  const choose = (row, event) => {
    event.currentTarget.closest('.fav-list')?.focus({ preventScroll: true });
    if (multi.handleClick(row.key, event)) {
      setViewedKey('');
    } else if (viewMode === 'grid') {
      openRow(row);
    } else if (photoTab) {
      multi.clear();
      setViewedKey(row.key);
    }
  };
  const selected = key => photoTab && (multi.selectedKeys.size ? multi.selectedKeys.has(key) : viewedKey === key);
  const showMenu = (event, row) => {
    event.preventDefault();
    setMenu({ point: { x: event.clientX, y: event.clientY }, row });
  };
  const menuItems = row => {
    const { item, collection } = row;
    const path = (inspection?.version === version && locationOf(item, collection)?.path) || item.path;
    const targets = photoTab && multi.selectedKeys.has(row.key) ? multi.actionItems : [row];
    return [
      { key: 'open', label: '打开', onSelect: () => openRow(row) },
      { key: 'reveal', label: '在 Finder 中显示', disabled: !path, onSelect: () => {
        invoke(CHANNELS.SHOW_IN_FOLDER, path).then(result => {
          if (!result?.success) throw new Error('无法在 Finder 中显示');
        }).catch(reason => setLocationNotice(reason.message));
      } },
      { key: 'copy-path', label: '复制路径', disabled: !path, onSelect: () => multi.copyPathsToClipboard([path]) },
      { key: 'remove', label: targets.length > 1 ? `取消收藏 ${targets.length} 张` : '取消收藏',
        onSelect: () => removeItems(targets.map(target => target.item), photoTab) }
    ];
  };

  function renderCard(row, width, coverHeight) {
    const { item, collection, key, path } = row;
    const location = locationOf(item, collection);
    const unavailable = locationBadge(location);
    const samples = unavailable || (location?.path && location.path !== item.path) ? [] : coverSamples(item);
    const single = item.kind === 'photoSet' || item.kind === 'album';
    const kind = item.cosSetId ? 'Cos 套图' : '文件夹';
    return (
      <GridCard key={key} dataKey={key} width={width} coverHeight={coverHeight}
        name={item.name} selected={selected(key)}
        meta={photoTab ? item.albumName || '图片' : `${kind}${Number.isFinite(item.imageCount) ? ` · ${item.imageCount} 张` : ''}`}
        cover={photoTab && path && !unavailable ? <Thumb absolutePath={path} /> : (
          <FavoriteCover samples={photoTab ? [] : single ? samples.slice(0, 1) : samples}
            location={location} image={photoTab} />
        )}
        favorited onToggleFavorite={() => removeItems([item], photoTab)}
        onClick={event => choose(row, event)} onContextMenu={event => showMenu(event, row)}
      />
    );
  }

  function renderRow(row, top) {
    const { item, collection, key, path } = row;
    const location = locationOf(item, collection);
    return (
      <div className={`fav-row${selected(key) ? ' selected' : ''}`} style={{ top }}
        key={key} data-key={key} onClick={event => choose(row, event)} onContextMenu={event => showMenu(event, row)}
        onDoubleClick={event => { if (!event.metaKey && !event.shiftKey) openRow(row); }}>
        <div className="fav-row-name">
          {photoTab ? (path && !locationBadge(location) ? <Thumb absolutePath={path} className="row-thumb" /> : <ImageIcon />) : <FolderIcon />}
          <span className="fav-row-title">{item.name}</span>
          <LocationBadge location={location} />
        </div>
        <div className="fav-row-kind">{photoTab ? item.albumName || '图片' : item.cosSetId ? 'Cos 套图' : '文件夹'}</div>
        <div>{photoTab ? formatFileSize(item.size) : Number.isFinite(item.imageCount) ? item.imageCount : '—'}</div>
        <div>{item.addedAt ? new Date(item.addedAt).toLocaleDateString('zh-CN') : '—'}</div>
        <button className="fav-heart" type="button" aria-label="取消收藏"
          onDoubleClick={event => event.stopPropagation()}
          onClick={event => { event.stopPropagation(); removeItems([item], photoTab); }}>
          <HeartIcon />
        </button>
      </div>
    );
  }

  return (
    <>
      <PageHeader
        variant={compactHeader ? 'compact' : 'inline'}
        title="我的收藏"
        controls={data ? (
          <>
            <select className="ctrl-select" aria-label="排序" value={currentSort}
              onChange={(event) => setSortKey(event.target.value)}>
              <option value="addedAt">收藏时间</option>
              <option value="name">名称</option>
              {photoTab ? <option value="size">大小</option> : <option value="imageCount">张数</option>}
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

          {rows.length === 0 ? (
            <div className="folder-state">
              <div>{photoTab ? '还没有收藏图片。' : '还没有收藏相册或套图。'}</div>
              <div className="fav-empty-hint">{photoTab ? '在图片上或大图查看器里点心形即可收藏。' : '在文件夹或套图上点心形即可收藏。'}</div>
            </div>
          ) : viewMode === 'grid' ? (
            <VirtualGrid key={tab} items={rows} scrollToIndex={photoTab ? jump : null}
              preservePositionScope={tab} renderItem={renderCard} />
          ) : (
            <FavoritesList key={tab} items={rows} jump={photoTab ? jump : null}
              columns={[
                { label: '名称', field: 'name' }, { label: '类型' },
                photoTab ? { label: '大小', field: 'size' } : { label: '张数', field: 'imageCount' },
                { label: '收藏时间', field: 'addedAt' }
              ]}
              sort={{ field: currentSort, direction: sortDir }}
              onSort={field => {
                setSortDir(field === currentSort ? (sortDir === 'asc' ? 'desc' : 'asc') : field === 'name' ? 'asc' : 'desc');
                setSortKey(field);
              }}
              renderRow={renderRow}
            />
          )}
        </>}
      </div>
      <StatusBar>{multi.message || (multi.selectedKeys.size ? `已选 ${multi.selectedKeys.size} 张` : null)}</StatusBar>
      <Menu open={Boolean(menu)} point={menu?.point} label="收藏菜单" onClose={() => setMenu(null)}
        items={menu ? menuItems(menu.row) : []} />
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
