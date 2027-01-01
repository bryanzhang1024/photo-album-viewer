import { interpretQuery, matchesQuery } from '../../../common/search-query';
import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import PageHeader from '../../shell/PageHeader';
import StatusBar from '../../shell/StatusBar';
import { FitIcon, ChevronLeftIcon, ChevronRightIcon, HeartIcon, SortAscIcon, SortDescIcon } from '../../icons';
import DensitySlider, { useDensityWheel } from '../../components/DensitySlider';
import useFolderSnapshot from './useFolderSnapshot';
import useFolderSiblings from './useFolderSiblings';
import useOtherFiles from './useOtherFiles';
import useBreakpoint, { isNarrowBreakpoint } from '../../hooks/useBreakpoint';
import useSettings from '../../hooks/useSettings';
import useWindowWidth from '../../hooks/useWindowWidth';
import useImageMultiSelection from '../../hooks/useImageMultiSelection';
import { ScrollMemoryContext } from '../../hooks/useScrollMemory';
import useMenuCapabilities from '../../hooks/useMenuCapabilities';
import { adjacentSetStep, isPlainKey, isTrashKey } from '../../hooks/interactionKeys';
import { handleSelectionKey, useIgnoreSelectionKey } from '../../hooks/selectionKeys';
import VirtualGrid from '../../components/VirtualGrid';
import FolderList from './FolderList';
import GridCard from './GridCard';
import ImageViewer from '../../components/ImageViewer';
import Menu from '../../components/Menu';
import { confirmAction } from '../../data/dialog';
import { loadFolderCover } from '../../data/directory';
import { loadThumbnail, peekThumbnail, retainThumbnailPath } from '../../data/thumbnails';
import { albumImageAbsolutePath, favoriteFolderEntry } from '../../data/album';
import {
  useFavoritesSnapshot,
  setFolderFavorite, setImageFavorite
} from '../../data/favorites';
import { startImageDrag } from '../../data/ipc';
import { PaneImageMoveContext } from '../../hooks/usePaneImageMove';
import useFolderWatch from './useFolderWatch';
import { imageTrashTarget, openExternal, revealInFinder, trashBatchMessage, trashImage } from '../../data/files';
import { compareFolders, compareWith, sortWithPinnedFolders } from '../../data/folderSort';
import {
  DENSITY_LEVELS as DENSITIES,
  getFolderSort, setFolderSort, defaultSortDirection, getFolderDensity, setFolderDensity
} from '../../data/prefs';
import './folder.css';

const SORT_FIELDS = [
  { key: 'name', label: '名称' },
  { key: 'imageCount', label: '图片' },
  { key: 'childCount', label: '子文件夹' },
  { key: 'mtimeMs', label: '修改日期' }
];

const SORT_FIELDS_PHOTO = [
  { key: 'name', label: '名称' },
  { key: 'size', label: '大小' },
  { key: 'mtimeMs', label: '修改日期' }
];

function fitStorageKey(sourceId, relativePath) {
  return `pav.fit.v1:${sourceId}:${relativePath}`;
}

export default function FolderPage({
  source,
  relativePath,
  viewMode,
  onViewModeChange,
  onSnapshotReady,
  onOpenFolder,
  onOpenRoots,
  favoriteNavigation, onOpenFavorites, onOpenOriginal,
  searchQuery = '',
  onSearchChange,
  onOpenInNewTab,
  folderPinMenuItem,
  onOpenInNewWindow,
  selectionScope = '',
  watchPaneId = 'first',
  comicReadContext = null,
  onComicPresented = null
}) {
  const {
    status, snapshot, items, error, reload, refreshGeneration, refreshPending,
    sourceId: snapshotSourceId, relativePath: snapshotPath
  } = useFolderSnapshot(source, relativePath, onSnapshotReady);
  const breakpoint = useBreakpoint();
  const windowWidth = useWindowWidth();
  const ignoreSelectionKey = useIgnoreSelectionKey();
  const settings = useSettings();
  const compactHeader = viewMode === 'list' || isNarrowBreakpoint(breakpoint);
  const ready = status === 'ready';
  const paneMove = useContext(PaneImageMoveContext);
  const query = useMemo(() => interpretQuery(searchQuery), [searchQuery]);
  const searching = Boolean(query.key);
  const { files: otherFiles, loading: otherFilesLoading, error: otherFilesError, reload: reloadOtherFiles } = useOtherFiles(source, relativePath, {
    enabled: viewMode === 'list' || searching || (
      ready && snapshotSourceId === source.sourceId && snapshotPath === relativePath && items.length === 0
    )
  });
  const [sortState, setSortState] = useState(() => getFolderSort(source.sourceId, relativePath));
  const [density, setDensity] = useState(() => getFolderDensity(source.sourceId, relativePath));
  const changeDensity = useCallback((next) => {
    setDensity(next);
    setFolderDensity(source.sourceId, relativePath, next);
  }, [source.sourceId, relativePath]);
  const onDensityWheel = useDensityWheel(density, changeDensity);
  const [selectedKey, setSelectedKey] = useState('');
  const [scrollRequest, setScrollRequest] = useState(null);
  const [viewerIndex, setViewerIndex] = useState(null);
  const [columns, setColumns] = useState(1);
  const [deletedKeys, setDeletedKeys] = useState(() => new Set());
  const batchInProgress = useRef(false);
  const [batchMessage, setBatchMessage] = useState('');
  const [favoriteNotice, setFavoriteNotice] = useState('');
  const fitKey = fitStorageKey(source.sourceId, relativePath);
  const [fitMode, setFitMode] = useState(() => window.localStorage.getItem(fitKey) === '1');
  useEffect(() => {
    setFitMode(window.localStorage.getItem(fitKey) === '1');
  }, [fitKey]);
  const { lookup: favoritesLookup } = useFavoritesSnapshot();
  const pinnedFolderPaths = settings.pinFavoriteFolders ? favoritesLookup.folderPaths : undefined;
  const { rootPath } = source;
  const [menu, setMenu] = useState(null);

  // 文件夹层与照片层各用自己可用的字段；缺失值在各组内排最后。
  const sorted = useMemo(() => {
    const { field, direction } = sortState;
    const imageField = ['name', 'size', 'mtimeMs'].includes(field) ? field : 'name';

    // 「混合」分组：只有名称/日期这类两层都有的字段才允许文件夹与图片混排；
    // 按张数/大小排序时仍保持文件夹在前，否则拿两种单位互相比较没有意义。
    if (settings.homeSortGrouping === 'mixed' && (field === 'name' || field === 'mtimeMs')) {
      return sortWithPinnedFolders(items, compareWith(field, direction), rootPath, pinnedFolderPaths);
    }
    const folders = sortWithPinnedFolders(
      items.filter((item) => item.kind === 'folder'), compareFolders(sortState), rootPath, pinnedFolderPaths
    );
    const images = items.filter((item) => item.kind === 'image').sort(compareWith(imageField, direction));
    return [...folders, ...images];
  }, [items, sortState, settings.homeSortGrouping, rootPath, pinnedFolderPaths]);

  const filtered = useMemo(() => {
    return sorted.filter((item) => !deletedKeys.has(item.key)
      && matchesQuery(query, [item.name]));
  }, [sorted, query, deletedKeys]);

  // Drop optimistic removals once the directory snapshot reflects them.
  useEffect(() => {
    if (status !== 'ready') return;
    const keys = new Set(items.map(item => item.key));
    setDeletedKeys(previous => {
      const remaining = [...previous].filter(key => keys.has(key));
      return remaining.length === previous.size ? previous : new Set(remaining);
    });
  }, [items, status]);

  // 搜索也覆盖非图片文件（列表「其他文件」段），与规格 D06/S09 一致。
  const filteredOtherFiles = useMemo(() => {
    const { field, direction } = sortState;
    // In a mixed folder the same columns show type and size for other files.
    const fileField = field === 'imageCount' ? 'kind' : field === 'childCount' ? 'size' : field;
    const matches = otherFiles.filter(file => matchesQuery(query, [file.name]));
    return matches.sort(compareWith(fileField, direction));
  }, [otherFiles, query, sortState]);

  const rowKeys = useMemo(() => [
    ...filtered.map((item) => item.key),
    ...(viewMode === 'list' ? filteredOtherFiles.map((file) => `file:${file.name}`) : [])
  ], [filtered, filteredOtherFiles, viewMode]);

  const images = useMemo(
    () => sorted
      .filter((item) => item.kind === 'image' && !deletedKeys.has(item.key))
      .map((item) => ({
        ...item,
        path: albumImageAbsolutePath(source.rootPath, item.relativePath),
        lastModified: item.mtimeMs
      })),
    [sorted, deletedKeys, source.rootPath]
  );
  // 搜索过滤后点开大图，只翻当前筛选结果（与 Cos 统一）
  const viewerImages = useMemo(
    () => filtered
      .filter((item) => item.kind === 'image')
      .map((item) => ({
        ...item,
        path: albumImageAbsolutePath(source.rootPath, item.relativePath),
        lastModified: item.mtimeMs
      })),
    [filtered, source.rootPath]
  );
  const viewerOpen = viewerIndex !== null && viewerImages.length > 0 && status !== 'error';
  useEffect(() => {
    if (!viewerOpen && viewerIndex !== null) setViewerIndex(null);
  }, [viewerOpen, viewerIndex]);

  const selectableImages = useMemo(() => filtered
    .filter(item => item.kind === 'image')
    .map(item => ({
      key: item.key, path: albumImageAbsolutePath(source.rootPath, item.relativePath),
      size: item.size, mtimeMs: item.mtimeMs
    })),
  [filtered, source.rootPath]);
  const gridScope = JSON.stringify([selectionScope, source.sourceId, relativePath, searchQuery, sortState.field, sortState.direction]);
  const selectedFolder = selectedKey && filtered.find(item => item.kind === 'folder' && item.key === selectedKey);
  const selectedFile = viewMode === 'list' && filteredOtherFiles.find(file => `file:${file.name}` === selectedKey);
  const fallbackPath = selectedFolder
    ? albumImageAbsolutePath(source.rootPath, selectedFolder.relativePath)
    : selectedFile && albumImageAbsolutePath(source.rootPath, [relativePath, selectedFile.name].filter(Boolean).join('/'));
  const multi = useImageMultiSelection({
    items: selectableImages,
    scopeKey: gridScope,
    fallbackKey: selectedKey,
    setFallbackKey: setSelectedKey,
    fallbackPath,
    enabled: !viewerOpen && ready,
    selectAll: viewMode === 'list'
  });

  const segments = relativePath.split('/').filter(Boolean);
  const title = segments.length > 0 ? segments[segments.length - 1] : (source?.label || '文件夹');
  // 面包屑每一级都可点：文件夹 → 照片来源根 → 中间各层；当前层只用标题展示。
  const crumbs = favoriteNavigation ? [{ label: '我的收藏', clickable: true }] : [
    { label: '文件夹', clickable: true },
    ...(segments.length > 0 ? [{ label: source?.label || '来源', clickable: true }] : []),
    ...segments.slice(0, -1).map((segment, index) => ({
      label: segment,
      clickable: true,
      relativePath: segments.slice(0, index + 1).join('/')
    }))
  ].filter((crumb) => crumb.label);

  const handleCrumbClick = (index) => {
    const crumb = crumbs[index];
    if (!crumb) return;
    if (index === 0) {
      if (favoriteNavigation) onOpenFavorites?.();
      else onOpenRoots?.();
      return;
    }
    if (index === 1) {
      onOpenFolder('');
      return;
    }
    if (typeof crumb.relativePath === 'string') {
      onOpenFolder(crumb.relativePath);
    }
  };
  const formatCount = (value) => Number(value).toLocaleString('zh-CN');
  const folders = ready ? snapshot.facts.childDirectoryCount : 0;
  const totalImages = ready ? images.length : 0;
  const otherCount = filteredOtherFiles.length;
  const noMatches = ready && searching && filtered.length + otherCount === 0;
  const countText = ready
    ? (searching
      ? (noMatches ? null : `${formatCount(filtered.length + otherCount)} 个结果`)
      : (folders > 0
        ? `${formatCount(folders)} 个文件夹${totalImages > 0 ? ` · ${formatCount(totalImages)} 张图片` : ''}${otherCount > 0 ? ` · ${otherCount} 个其他文件` : ''}`
        : `${formatCount(totalImages)} 张照片${otherCount > 0 ? ` · ${otherCount} 个其他文件` : ''}`))
    : status === 'error' ? '读取失败' : '读取中…';

  const toggleFit = () => {
    const next = !fitMode;
    setFitMode(next);
    window.localStorage.setItem(fitKey, next ? '1' : '0');
  };

  const openImageByKey = (key) => {
    const index = viewerImages.findIndex((item) => item.key === key);
    if (index >= 0) setViewerIndex(index);
  };

  const openFolder = (target) => onOpenFolder(target);

  const siblings = useFolderSiblings(source, favoriteNavigation ? '' : relativePath, refreshGeneration, refreshPending);
  const siblingIndex = favoriteNavigation?.index ?? siblings.index;
  const siblingCount = favoriteNavigation?.count ?? siblings.paths.length;
  const canPrev = siblingIndex > 0;
  const canNext = siblingIndex >= 0 && siblingIndex < siblingCount - 1;
  const switchFolder = (step) => {
    if ((step < 0 && canPrev) || (step > 0 && canNext)) {
      if (favoriteNavigation) favoriteNavigation.move(step);
      else onOpenFolder(siblings.paths[siblingIndex + Math.sign(step)]);
    }
  };

  const handleOpen = (item) => {
    if (item.kind === 'folder') {
      openFolder(item.relativePath);
      return;
    }
    openImageByKey(item.key);
  };

  const handleGridClick = (item, event) => {
    setBatchMessage('');
    if (multi.handleClick(item.key, event)) {
      setSelectedKey('');
      return;
    }
    if (item.kind === 'folder') {
      openFolder(item.relativePath);
      return;
    }
    openImageByKey(item.key);
  };

  const albumPath = albumImageAbsolutePath(source.rootPath, relativePath);
  const isAlbum = totalImages > 0 && folders === 0;

  useMenuCapabilities({
    copyPath: ready && Boolean(multi.actionItems.length || fallbackPath),
    previousSet: canPrev,
    nextSet: canNext,
    moveAdjacent: switchFolder
  });

  const itemAbsolutePath = (item) => albumImageAbsolutePath(source.rootPath, item.relativePath);
  const trashSelection = async (selected = multi.actionItems) => {
    if (batchInProgress.current || !selected.length) return;

    const targets = selected.map(item => ({ key: item.key, target: imageTrashTarget(item) }));
    batchInProgress.current = true;
    try {
      if (!await confirmAction(`将 ${targets.length} 张图片移到废纸篓？`, { confirmLabel: '移到废纸篓' })) return;
      setBatchMessage('正在移到废纸篓…');
      const deleted = [];
      let skipped = 0;
      for (const { key, target } of targets) {
        const result = await trashImage(target).catch(() => null);
        if (result?.success) deleted.push(key);
        else if (result?.skipped) skipped += 1;
      }
      setDeletedKeys(previous => new Set([...previous, ...deleted]));
      setBatchMessage(trashBatchMessage(targets.length, deleted.length, skipped));
      if (deleted.length) reload();
    } catch (error) {
      setBatchMessage(error?.message || '移到废纸篓失败');
    } finally {
      batchInProgress.current = false;
    }
  };

  useEffect(() => { setBatchMessage(''); }, [gridScope]);

  const pathsForImage = item => multi.selectedKeys.has(item.key) ? multi.selectedPaths : [itemAbsolutePath(item)];
  const dragImages = (event, item) => {
    const blocked = event.target.closest?.('button') || batchInProgress.current;
    if (!paneMove || blocked) {
      event.preventDefault();
      if (!blocked) startImageDrag(pathsForImage(item));
      return;
    }
    const dragged = multi.selectedKeys.has(item.key)
      ? filtered.filter(photo => multi.selectedKeys.has(photo.key)) : [item];
    paneMove.start(event, watchPaneId, dragged.map(({ name, size, mtimeMs, ino, dev }) => ({ name, size, mtimeMs, ino, dev })));
  };
  const dragOriginal = paneMove ? item => {
    if (!batchInProgress.current) startImageDrag(pathsForImage(item));
  } : undefined;

  const folderEntry = favoriteFolderEntry(source.rootPath, {
    relativePath, name: title, kind: isAlbum ? 'photoSet' : 'folder', imageCount: images.length,
    samples: images.length ? images.slice(0, 4).map(image => image.relativePath) : snapshot?.approximate?.coverSamples
  });
  const favorited = favoritesLookup.folderPaths.has(albumPath);
  const isItemFavorited = (item) => (
    item.kind === 'image'
      ? favoritesLookup.imagePaths.has(itemAbsolutePath(item))
      : favoritesLookup.folderPaths.has(itemAbsolutePath(item))
  );
  const toggleFavorite = async () => {
    setFavoriteNotice('');
    try {
      await setFolderFavorite(folderEntry, !favorited);
    } catch {
      setFavoriteNotice('未能保存收藏，请重试。');
    }
  };
  const toggleItemFavorite = async (item) => {
    const liked = !isItemFavorited(item);
    setFavoriteNotice('');
    try {
      if (item.kind === 'image') {
        await setImageFavorite(
          { path: itemAbsolutePath(item), name: item.name, size: item.size, lastModified: item.mtimeMs },
          albumPath,
          title,
          liked
        );
      } else {
        const samples = liked && !item.coverSamples?.length && item.childCount !== 0
          ? await loadFolderCover(source, item.relativePath, item.mtimeMs) : item.coverSamples;
        await setFolderFavorite(favoriteFolderEntry(source.rootPath, {
          relativePath: item.relativePath, name: item.name,
          kind: item.childCount > 0 ? 'folder' : 'photoSet', imageCount: item.imageCount || 0, samples
        }), liked);
      }
    } catch {
      setFavoriteNotice('未能保存收藏，请重试。');
    }
  };

  const removeSelectionKeys = multi.removeKeys;
  const clearMovedSelection = useCallback(moved => {
    const keys = new Set(moved.map(({ fromName }) => `image:${[relativePath, fromName].filter(Boolean).join('/')}`));
    removeSelectionKeys(keys);
    setSelectedKey(previous => keys.has(previous) ? '' : previous);
  }, [relativePath, removeSelectionKeys]);
  useFolderWatch({
    paneId: watchPaneId, sourceId: source.sourceId, rootPath: source.rootPath, relativePath, status, snapshot,
    matchesSnapshot: snapshotSourceId === source.sourceId && snapshotPath === relativePath,
    refreshPending, reload, reloadOtherFiles, clearMovedSelection
  });

  const selectRow = (key, index) => {
    setSelectedKey(key);
    setScrollRequest({ scope: gridScope, index, align: 'nearest' });
  };

  const scrollMemory = useContext(ScrollMemoryContext);
  const previousView = useRef(viewMode);
  useLayoutEffect(() => {
    if (previousView.current === viewMode) return;
    const visibleAnchor = scrollMemory?.[previousView.current]?.anchor;
    previousView.current = viewMode;
    const selectedIndex = rowKeys.indexOf(multi.actionItems[0]?.key || selectedKey);
    const anchorIndex = rowKeys.indexOf(visibleAnchor);
    const index = selectedIndex >= 0 ? selectedIndex : anchorIndex;
    setScrollRequest(index < 0 ? null : { scope: gridScope, index, align: selectedIndex >= 0 ? 'nearest' : 'start' });
  }, [viewMode, multi.actionItems, selectedKey, rowKeys, gridScope, scrollMemory]);

  const closeViewer = (lastIndex) => {
    setViewerIndex(null);
    const viewed = viewerImages[lastIndex];
    if (!viewed) return;
    multi.clear();
    selectRow(viewed.key, rowKeys.indexOf(viewed.key));
  };

  const onIdlePrefetch = useCallback((slice, maxEdge) => {
    const releases = [];
    for (const item of slice) {
      const isImage = item.kind === 'image';
      const relativePath = isImage ? item.relativePath : item.coverSamples?.[0];
      if (!relativePath) continue;
      const path = albumImageAbsolutePath(source.rootPath, relativePath);
      const mtimeMs = isImage ? item.mtimeMs : undefined;
      const options = {
        ...(isImage && Number.isFinite(item.size) ? { size: item.size } : {}),
        ...(Number.isFinite(maxEdge) ? { maxEdge } : {})
      };
      if (peekThumbnail(source.rootPath, relativePath, mtimeMs, options)) continue;
      releases.push(retainThumbnailPath(path));
      loadThumbnail(source.rootPath, relativePath, 1, mtimeMs, options).catch(() => {});
    }
    return () => releases.forEach(release => release());
  }, [source.rootPath]);

  useEffect(() => {
    const canHandleBrowsingEvent = (event) => !viewerOpen && !menu && !ignoreSelectionKey(event);
    const onKey = (event) => {
      if (!canHandleBrowsingEvent(event)) return;
      const step = adjacentSetStep(event);
      if (step && siblingIndex >= 0) {
        event.preventDefault();
        if (!event.repeat) switchFolder(step);
        return;
      }
      if (!ready) return;
      if (isTrashKey(event)) {
        if (multi.actionItems.length) {
          event.preventDefault();
          if (!event.repeat) void trashSelection();
        }
        return;
      }

      const item = filtered.find((entry) => entry.key === selectedKey);
      const file = viewMode === 'list' && filteredOtherFiles.find((entry) => `file:${entry.name}` === selectedKey);
      if (handleSelectionKey(event, {
        keys: rowKeys, columns: viewMode === 'grid' ? columns : 1, selectedKey,
        onSelect: selectRow, onNavigate: multi.clear,
        onOpen: () => {
          if (!item && !file) return;
          event.preventDefault();
          if (item) handleOpen(item);
          else openExternal(albumImageAbsolutePath(albumPath, file.name))
            .catch((reason) => setBatchMessage(reason?.message || '打开文件失败'));
        },
        onPreview: () => {
          if (item?.kind !== 'image') return;
          event.preventDefault();
          openImageByKey(item.key);
        }
      })) return;
      if (!isPlainKey(event) || event.repeat) return;

      const lower = event.key.toLowerCase();
      if (lower === 'r' && viewerImages.length > 0) {
        event.preventDefault();
        setViewerIndex(Math.floor(Math.random() * viewerImages.length));
      } else if (viewMode === 'list' && lower === 'c' && item) {
        event.preventDefault();
        toggleItemFavorite(item);
      } else if (viewMode === 'list' && lower === 'o' && (item || file)) {
        event.preventDefault();
        const path = item ? itemAbsolutePath(item) : albumImageAbsolutePath(albumPath, file.name);
        revealInFinder(path).catch(reason => setBatchMessage(reason.message));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  });

  const controls = (
    <>
      {siblingIndex >= 0 ? (
        <div className="album-nav">
          <button className="icon-button" type="button" aria-label="上一个文件夹" disabled={!canPrev}
            onClick={() => switchFolder(-1)}><ChevronLeftIcon /></button>
          <span className="album-pos">{`${siblingIndex + 1} / ${siblingCount}`}</span>
          <button className="icon-button" type="button" aria-label="下一个文件夹" disabled={!canNext}
            onClick={() => switchFolder(1)}><ChevronRightIcon /></button>
        </div>
      ) : null}
      {onOpenOriginal ? <button className="text-button" type="button" onClick={onOpenOriginal}>在原位置打开</button> : null}
      <button className={`icon-button${favorited ? ' favorited' : ''}`} type="button"
        aria-label={isAlbum ? '收藏这个相簿' : '收藏这个文件夹'}
        aria-pressed={favorited} onClick={toggleFavorite}><HeartIcon /></button>
      {viewMode === 'grid' && totalImages > 0 ? (
        <button
          className={`icon-button${fitMode ? ' active' : ''}`}
          type="button"
          aria-label="完整显示"
          title={fitMode ? '完整显示（点击切换为铺满裁切）' : '完整显示'}
          aria-pressed={fitMode}
          onClick={toggleFit}
        >
          <FitIcon />
        </button>
      ) : null}
      <select
        className="ctrl-select"
        aria-label="排序"
        value={sortState.field}
        onChange={(event) => {
          const field = event.target.value;
          const next = { field, direction: defaultSortDirection(field) };
          setSortState(next);
          setFolderSort(source.sourceId, relativePath, next);
        }}
      >
        {(isAlbum ? SORT_FIELDS_PHOTO : SORT_FIELDS).map((field) => (
          <option key={field.key} value={field.key}>{field.label}</option>
        ))}
      </select>
      <button
        className="icon-button"
        type="button"
        aria-label={sortState.direction === 'asc' ? '升序，点击改为降序' : '降序，点击改为升序'}
        aria-pressed={sortState.direction === 'desc'}
        onClick={() => {
          const next = { ...sortState, direction: sortState.direction === 'asc' ? 'desc' : 'asc' };
          setSortState(next);
          setFolderSort(source.sourceId, relativePath, next);
        }}
      >
        {sortState.direction === 'asc' ? <SortAscIcon /> : <SortDescIcon />}
      </button>
      {viewMode === 'grid' ? <DensitySlider value={density} onChange={changeDensity} /> : null}
    </>
  );

  const openMenu = (event, item) => setMenu({ point: { x: event.clientX, y: event.clientY }, item });
  const buildMenuItems = (item) => {
    if (!item) return [];
    const absolutePath = itemAbsolutePath(item);
    const paths = pathsForImage(item);
    const favoritedNow = isItemFavorited(item);
    const items = [
      { key: 'open', label: '打开', onSelect: () => {
        if (item.kind === 'file') openExternal(absolutePath).catch(reason => setBatchMessage(reason?.message || '打开文件失败'));
        else handleOpen(item);
      } }
    ];
    if (item.kind === 'folder') {
      const pin = folderPinMenuItem?.({ kind: 'folder', sourceId: source.sourceId, relativePath: item.relativePath });
      if (pin) items.push(pin);
      items.push(
        {
          key: 'new-tab',
          label: '在新标签页打开',
          onSelect: () => onOpenInNewTab?.({
            kind: 'folder',
            sourceId: source.sourceId,
            relativePath: item.relativePath
          })
        },
        {
          key: 'new-window',
          label: '在新窗口中打开',
          onSelect: () => onOpenInNewWindow?.({
            kind: 'folder',
            sourceId: source.sourceId,
            relativePath: item.relativePath
          })
        }
      );
    }
    items.push(
      {
        key: 'copy-path',
        label: paths.length > 1 ? `复制 ${paths.length} 条路径` : '复制路径',
        onSelect: () => multi.copyPathsToClipboard(paths)
      },
      ...(item.kind === 'file' ? [] : [{
        key: 'favorite',
        label: favoritedNow ? '取消收藏' : '添加到收藏',
        onSelect: () => toggleItemFavorite(item)
      }]),
      {
        key: 'reveal',
        label: '在 Finder 中显示',
        onSelect: () => {
          revealInFinder(absolutePath).catch(reason => setBatchMessage(reason.message));
        }
      }
    );
    if (item.kind === 'image') {
      items.splice(1, 0, {
        key: 'copy-image',
        label: paths.length > 1 ? `复制 ${paths.length} 张原图` : '复制原图',
        onSelect: () => multi.copyFilesToClipboard(paths)
      });
      const selected = multi.selectedKeys.has(item.key) ? multi.actionItems : [{ ...item, path: absolutePath }];
      items.push({ key: 'trash-selection', label: '移到废纸篓', onSelect: () => trashSelection(selected) });
    }
    return items;
  };

  return (
    <>
      <PageHeader
        variant={compactHeader ? 'compact' : 'inline'}
        crumbs={crumbs}
        title={title}
        count={countText}
        controls={controls}
        onCrumbClick={handleCrumbClick}
      />
      <div className="folder-body" data-folder-move-target={
        ready && snapshot?.status === 'ready' && snapshotSourceId === source.sourceId && snapshotPath === relativePath
      }>
        {status === 'loading' ? <div className="folder-state">正在读取目录…</div> : null}
        {status === 'error' ? (
          <div className="folder-state error">
            <div>{error || '这个文件夹读取失败'}</div>
            <div className="folder-state-hint">可能是外接盘没接上、目录被删除，或没有访问权限。</div>
            <button className="btn-primary" type="button" onClick={reload}>重试</button>
          </div>
        ) : null}
        {ready && filtered.length === 0 && !searching && otherCount === 0 ? <div className="folder-state">这个文件夹是空的</div> : null}
        {noMatches && otherFilesLoading ? <div className="folder-state" role="status">正在查找文件…</div> : null}
        {noMatches && !otherFilesLoading && otherFilesError ? (
          <div className="folder-state error" role="alert">
            <div>暂时无法读取文件列表</div>
            <button className="btn-primary" type="button" onClick={reloadOtherFiles}>重试</button>
          </div>
        ) : null}
        {noMatches && !otherFilesLoading && !otherFilesError ? (
          <div className="folder-state">
            <div>没有找到「{searchQuery.trim()}」。</div>
            <button className="btn-primary" type="button" onClick={() => onSearchChange?.('')}>清除搜索</button>
          </div>
        ) : null}
        {ready && filtered.length === 0 && otherCount > 0 && viewMode === 'grid' ? (
          <div className="folder-state">
            <div>{searching
              ? `找到 ${formatCount(otherCount)} 个其他文件，网格只显示图片和子文件夹。`
              : '这个文件夹里没有可显示的图片或子文件夹。'}</div>
            <button className="btn-primary" type="button" onClick={() => onViewModeChange('list')}>用列表查看</button>
          </div>
        ) : null}
        {ready && filtered.length > 0 && viewMode === 'grid' ? (
          <VirtualGrid
            items={filtered}
            onIdlePrefetch={onIdlePrefetch}
            onColumnsChange={setColumns}
            scrollToIndex={scrollRequest?.scope === gridScope ? scrollRequest : null}
            preservePositionScope={gridScope}
            selection={{ ...multi,
              clear: () => { multi.clear(); setSelectedKey(''); setBatchMessage(''); },
              setBoxSelection: (keys, snapshot) => { multi.setBoxSelection(keys, snapshot); setBatchMessage(''); }
            }}
            onWheel={onDensityWheel}
            minItemWidth={windowWidth < 760
              ? Math.max(200, DENSITIES[density].minWidth)
              : DENSITIES[density].minWidth}
            renderItem={(item, width, coverHeight, _index, thumbOptions) => (
              <GridCard
                key={item.key}
                item={item}
                rootPath={source.rootPath}
                width={width}
                coverHeight={coverHeight}
                selected={multi.selectedKeys.size ? multi.selectedKeys.has(item.key) : selectedKey === item.key}
                contain={fitMode}
                showFilename={settings.showFilename}
                coverMode={settings.folderCoverMode}
                favorited={isItemFavorited(item)}
                onClick={handleGridClick}
                dragOriginal={item.kind === 'image' ? dragOriginal : undefined}
                onDragStart={item.kind === 'image' ? dragImages : undefined}
                onToggleFavorite={toggleItemFavorite}
                onContextMenu={openMenu}
                thumbOptions={thumbOptions}
              />
            )}
          />
        ) : null}
        {ready && (filtered.length > 0 || filteredOtherFiles.length > 0) && viewMode === 'list' ? (
          <FolderList
            items={filtered}
            preservePositionScope={gridScope}
            scrollToIndex={scrollRequest?.scope === gridScope ? scrollRequest : null}
            otherFiles={filteredOtherFiles}
            rootPath={source.rootPath}
            selectedKey={multi.selectedKeys.size ? '' : selectedKey}
            selectedKeys={multi.selectedKeys}
            isItemFavorited={isItemFavorited}
            onToggleFavorite={toggleItemFavorite}
            onContextMenu={openMenu}
            onDragStart={dragImages}
            dragOriginal={dragOriginal}
            relativePath={relativePath}
            isPhotoLayer={isAlbum}
            sort={sortState}
            onSort={(field) => {
              const direction = sortState.field === field
                ? (sortState.direction === 'asc' ? 'desc' : 'asc')
                : defaultSortDirection(field);
              const next = { field, direction };
              setSortState(next);
              setFolderSort(source.sourceId, relativePath, next);
            }}
            onSelect={(item, event) => {
              setBatchMessage('');
              if (multi.handleClick(item.key, event)) {
                setSelectedKey('');
                return;
              }
              multi.clear();
              setSelectedKey(item.key);
            }}
            onOpen={handleOpen}
            onOpenFile={(file) => {
              openExternal(albumImageAbsolutePath(albumPath, file.name))
                .catch((reason) => setBatchMessage(reason?.message || '打开文件失败'));
            }}
          />
        ) : null}
      </div>
      <StatusBar>{favoriteNotice || multi.message || batchMessage || (multi.selectedPaths.length ? `已选 ${multi.selectedPaths.length} 张` : null)}</StatusBar>
      <Menu
        open={Boolean(menu)}
        point={menu?.point}
        label="卡片菜单"
        onClose={() => setMenu(null)}
        items={menu ? buildMenuItems(menu.item) : []}
      />
      {viewerOpen ? (
        <ImageViewer
          images={viewerImages}
          initialIndex={Math.min(viewerIndex, viewerImages.length - 1)}
          title={title}
          albumPath={snapshot?.locator?.absolutePath || ''}
          albumName={title}
          onClose={closeViewer}
          onPresented={image => onComicPresented?.(image)}
          onDeleted={(image) => {
            setDeletedKeys((prev) => new Set(prev).add(image.key));
          }}
        />
      ) : null}
    </>
  );
}
