import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ScrollMemoryContext } from '../../hooks/useScrollMemory';
import PageHeader from '../../shell/PageHeader';
import useBreakpoint from '../../hooks/useBreakpoint';
import StatusBar from '../../shell/StatusBar';
import Thumb from '../../components/Thumb';
import GridCard from '../../components/GridCard';
import VirtualGrid from '../../components/VirtualGrid';
import Menu from '../../components/Menu';
import ImageViewer from '../../components/ImageViewer';
import {
  ChevronLeftIcon, ChevronRightIcon, ShuffleIcon, HeartIcon, FitIcon
} from '../../icons';
import { confirmAction } from '../../data/dialog';
import { revealInFinder } from '../../data/files';
import { invoke, startImageDrag, CHANNELS } from '../../data/ipc';
import {
  getSet, getSetImages, listSetIds, listRandomSetIds
} from '../../data/cos';
import { photoCardItems, setFavoriteEntry } from './cardItems';
import useSettings from '../../hooks/useSettings';
import useMenuCapabilities from '../../hooks/useMenuCapabilities';
import { useIgnoreSelectionKey } from '../../hooks/selectionKeys';
import { isTrashKey } from '../../hooks/interactionKeys';
import useGridSelection from './useGridSelection';
import useCosFavorites from './useCosFavorites';
import useCosAutoRefresh from './useCosAutoRefresh';
import useWindowWidth from '../../hooks/useWindowWidth';
import useImageMultiSelection from '../../hooks/useImageMultiSelection';
import { COS_ALBUM_SORT_FIELDS, minWidthForDensity, useCosDensity, useCosFit, useCosSort } from './useCosPrefs';
import CosHeaderControls from './CosHeaderControls';
import './cos.css';

const PAGE_SIZE = 120;

const ENTRANCE = {
  characters: { label: '按角色', kind: 'cos-characters' },
  cosers: { label: '按署名', kind: 'cos-cosers' }
};

/** 套内照片：网格 + 查看器；页头与文件夹照片层一致（上一套/下一套、收藏、完整显示、排序、密度）。 */
export default function CosSetAlbumPage({
  setId, setName, options = null, origin = null, onNavigateSet, onNavigate,
  searchQuery = '', onSearchChange, selectionScope = '', favoriteNavigation, requestNavigation
}) {
  const ignoreSelectionKey = useIgnoreSelectionKey();
  const settings = useSettings();
  const scrollMemory = useContext(ScrollMemoryContext);
  const breakpoint = useBreakpoint();
  const compactHeader = breakpoint === 'medium' || breakpoint === 'small';
  const [set, setSet] = useState(null);
  const [images, setImages] = useState([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [viewerIndex, setViewerIndex] = useState(null);
  const [resolvedQueue, setResolvedQueue] = useState(null);
  const queueKey = options && JSON.stringify(options);
  const setIds = origin?.setIds || (resolvedQueue?.key === queueKey ? resolvedQueue.ids : []);
  const position = favoriteNavigation?.index ?? setIds.indexOf(setId);
  const queueLength = favoriteNavigation?.count ?? setIds.length;
  const [menu, setMenu] = useState(null);
  const [batchMessage, setBatchMessage] = useState('');

  const [sort, setSort] = useCosSort(`set:${setId}`, 'name');
  const [density, setDensity] = useCosDensity();
  const windowWidth = useWindowWidth();
  const minItemWidth = minWidthForDensity(density, windowWidth);
  const [fit, setFit] = useCosFit(setId);
  const { isAlbumFavorited, isPhotoFavorited, toggleAlbum, togglePhoto, favoriteNotice } = useCosFavorites();
  const manualRefreshRef = useRef(null);
  const boundCopy = useRef(null);
  const generationRef = useRef(0);
  const loadingMoreRef = useRef(null);
  const batchInProgress = useRef(false);

  const fetchPage = useCallback((offset, limit = PAGE_SIZE, force = false, refreshIfMissing = true) => {
    const locationId = boundCopy.current?.setId === setId ? boundCopy.current.locationId : null;
    return getSetImages(setId, {
      offset,
      limit,
      sortBy: sort.field,
      sortDirection: sort.direction,
      ...(locationId ? { locationId } : {}),
      ...(searchQuery ? { searchQuery } : {}),
      ...(force ? { forceRefresh: true } : {}),
      ...(!refreshIfMissing ? { refreshIfMissing: false } : {})
    });
  }, [setId, sort.field, sort.direction, searchQuery]);

  const reloadImages = useCallback(async (limit, force = false, refreshIfMissing = true) => {
    const generation = ++generationRef.current;
    if (force) manualRefreshRef.current = generation;
    loadingMoreRef.current = null;
    setLoading(true);
    setError('');
    try {
      let page = await fetchPage(0, limit, force, refreshIfMissing);
      if (generationRef.current !== generation) return;
      if (page?.success === false) throw new Error(page.error || '套图目录当前不可用');
      const locationId = page?.locationId;
      if (locationId) boundCopy.current = { setId, locationId };
      const setRecord = page?.set;
      const loaded = [...(page?.images || [])];
      // The service caps a single response; retain the prefix already loaded by the viewer.
      while (page?.hasMore && loaded.length < limit && generationRef.current === generation) {
        page = await fetchPage(loaded.length, limit - loaded.length);
        if (page?.success === false) throw new Error(page.error || '套图目录当前不可用');
        if (!page?.images?.length) break;
        loaded.push(...page.images);
      }
      if (generationRef.current !== generation) return;
      setImages(loaded);
      setTotal(page?.totalCount || 0);
      setHasMore(Boolean(page?.hasMore));
      const record = setRecord ?? await getSet(setId, locationId).catch(() => null);
      if (generationRef.current === generation) setSet(record);
    } catch (reason) {
      if (generationRef.current === generation) {
        setImages([]);
        setTotal(0);
        setHasMore(false);
        setError(reason?.message || '读取失败');
      }
    } finally {
      if (manualRefreshRef.current === generation) manualRefreshRef.current = null;
      if (generationRef.current === generation) setLoading(false);
    }
  }, [fetchPage, setId]);

  const initialLimit = Math.max(PAGE_SIZE, scrollMemory?.grid?.count || 0);
  useEffect(() => {
    setImages([]);
    setTotal(0);
    setHasMore(false);
    setViewerIndex(null);
    reloadImages(Math.max(PAGE_SIZE, scrollMemory?.grid?.count || 0));
    return () => {
      generationRef.current += 1;
      manualRefreshRef.current = null;
    };
  }, [reloadImages, scrollMemory]);

  const refreshLimit = Math.max(initialLimit, images.length);
  const onAutoRefresh = useCallback(() => {
    if (manualRefreshRef.current === null) reloadImages(refreshLimit, false, false);
  }, [reloadImages, refreshLimit]);
  const onManualRefresh = useCallback(() => {
    if (manualRefreshRef.current === null) reloadImages(refreshLimit, true);
  }, [reloadImages, refreshLimit]);
  useCosAutoRefresh(onAutoRefresh, onManualRefresh, { setId });

  useEffect(() => {
    let alive = true;
    if (!queueKey || origin?.setIds || origin?.viewKind === 'favorites') return undefined;
    listSetIds(options)
      .then((ids) => {
        if (!alive) return;
        setResolvedQueue({ key: queueKey, ids: Array.isArray(ids) ? ids : [] });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queueKey, origin]);

  const navigateTo = useCallback(async (resolveId, targetOrigin = origin) => {
    const resolve = async () => {
      const targetId = await resolveId();
      if (!targetId) return null;
      const record = await getSet(targetId).catch(() => null);
      return { setId: targetId, name: record?.displayName || '', options, origin: targetOrigin };
    };
    if (requestNavigation) await requestNavigation(resolve, onNavigateSet);
    else {
      const target = await resolve();
      if (target) onNavigateSet?.(target);
    }
  }, [requestNavigation, onNavigateSet, options, origin]);

  const goRelative = useCallback((offset) => {
    if (favoriteNavigation) return favoriteNavigation.move(offset);
    if (position >= 0) navigateTo(() => setIds[position + offset]);
  }, [favoriteNavigation, position, setIds, navigateTo]);

  const openRandom = () => {
    navigateTo(async () => {
      const pool = origin?.setIds || await listRandomSetIds(options || {}).catch(() => []);
      if (!Array.isArray(pool)) return null;
      const candidates = pool.filter(id => id !== setId);
      return candidates[Math.floor(Math.random() * candidates.length)];
    });
  };

  const loadMore = useCallback((target = images.length) => {
    const active = loadingMoreRef.current;
    if (active) {
      active.target = Math.max(active.target, target);
      return active.promise;
    }
    if (loading || !hasMore || batchInProgress.current) return false;
    const request = { target };
    loadingMoreRef.current = request;
    const generation = generationRef.current;
    setLoading(true);
    setError('');
    request.promise = (async () => {
      const loaded = [];
      let page;
      try {
        do {
          page = await fetchPage(images.length + loaded.length);
          if (generationRef.current !== generation) return false;
          if (page?.success === false) throw new Error(page.error || '加载失败');
          if (!page?.images?.length) break;
          loaded.push(...page.images);
        } while (page.hasMore && images.length + loaded.length <= request.target);

        setImages((prev) => [...prev, ...loaded]);
        setTotal(page?.totalCount || 0);
        setHasMore(Boolean(page?.hasMore && page.images?.length));
        return true;
      } catch (reason) {
        if (generationRef.current === generation) setError(reason?.message || '加载失败');
        return false;
      } finally {
        if (generationRef.current === generation) {
          loadingMoreRef.current = null;
          setLoading(false);
        }
      }
    })();
    return request.promise;
  }, [loading, hasMore, fetchPage, images.length]);

  const title = set?.displayName || setName || '套图';
  const countText = loading && images.length === 0
    ? '读取中…'
    : `${Number(total).toLocaleString('zh-CN')} 张照片`;
  const cards = useMemo(() => photoCardItems(images), [images]);
  const selectableImages = useMemo(() => cards.map(card => ({ key: card.key, path: card.payload.image.path })), [cards]);
  const viewerOpen = viewerIndex !== null && images.length > 0;
  useEffect(() => {
    if (!viewerOpen && viewerIndex !== null) setViewerIndex(null);
  }, [viewerOpen, viewerIndex]);
  const viewerImages = useMemo(() => images.map((image) => ({
    path: image.path,
    name: image.name,
    size: image.size,
    cosSetId: setId,
    lastModified: image.lastModified,
    mtimeMs: image.mtimeMs
  })), [images, setId]);
  const canPrev = position > 0;
  const canNext = position >= 0 && position < queueLength - 1;
  const albumEntry = setFavoriteEntry(set);
  const albumFavorited = albumEntry ? isAlbumFavorited(albumEntry.path, albumEntry.cosSetId) : false;
  const albumPath = albumEntry?.path || '';

  const openPhoto = useCallback((card) => setViewerIndex(card.payload.index), []);
  const { selectedKey, setSelectedKey, select, setColumns, scrollRequest } = useGridSelection({
    items: cards,
    enabled: !viewerOpen && !menu && !error,
    onOpen: openPhoto,
    onPreview: openPhoto,
    onRandom: () => setViewerIndex(Math.floor(Math.random() * images.length)),
    onNavigate: () => multi.clear(),
    switchSet: goRelative
  });
  const multi = useImageMultiSelection({
    items: selectableImages,
    scopeKey: JSON.stringify([selectionScope, setId, searchQuery, sort.field, sort.direction]),
    fallbackKey: selectedKey,
    setFallbackKey: setSelectedKey,
    enabled: !viewerOpen && !menu && !error
  });
  useMenuCapabilities({
    copyPath: Boolean(multi.actionItems.length),
    previousSet: canPrev,
    nextSet: canNext,
    moveAdjacent: goRelative
  });

  const closeViewer = (lastIndex) => {
    setViewerIndex(null);
    if (!cards[lastIndex]) return;
    multi.clear();
    select(cards[lastIndex].key, lastIndex);
  };

  const latestRead = useRef(null);
  useLayoutEffect(() => {
    latestRead.current = { setId, selectionScope, reloadImages, refreshLimit };
    return () => { latestRead.current = null; };
  }, [setId, selectionScope, reloadImages, refreshLimit]);
  useEffect(() => { setBatchMessage(''); }, [selectionScope, reloadImages]);

  const removeDeletedImages = useCallback((paths) => {
    const deleted = new Set(paths);
    generationRef.current += 1;
    loadingMoreRef.current = null;
    setImages((previous) => previous.filter((image) => !deleted.has(image.path)));
    setTotal((value) => Math.max(0, value - deleted.size));
    setLoading(false);
  }, []);

  const selectedPhotos = multi.actionItems;
  const trashPhotos = async (photos) => {
    if (batchInProgress.current || !photos.length) return;
    const paths = [...new Set(photos.map((photo) => photo.path))];
    batchInProgress.current = true;
    let generation;
    const deleted = [];
    try {
      if (!await confirmAction(`将 ${paths.length} 张图片移到废纸篓？`, { confirmLabel: '移到废纸篓' })) return;
      // Cancel an in-flight append before the server's offsets begin changing.
      if (loadingMoreRef.current) {
        generationRef.current += 1;
        loadingMoreRef.current = null;
      }
      generation = generationRef.current;
      setLoading(true);
      setBatchMessage('正在移到废纸篓…');
      for (const path of paths) {
        const result = await invoke(CHANNELS.TRASH_IMAGE, path).catch(() => null);
        if (result?.success) deleted.push(path);
      }
    } catch (error) {
      setBatchMessage(error?.message || '移到废纸篓失败');
      return;
    } finally {
      batchInProgress.current = false;
    }

    const latest = latestRead.current;
    if (latest?.setId !== setId) return;
    if (latest.reloadImages === reloadImages && latest.selectionScope === selectionScope) {
      const failed = paths.length - deleted.length;
      setBatchMessage(`已移到废纸篓 ${deleted.length} 张${failed ? ` · 失败 ${failed} 张` : ''}`);
    }
    if (generation === generationRef.current) {
      if (deleted.length) removeDeletedImages(deleted);
      else setLoading(false);
    } else if (deleted.length) {
      latest.reloadImages(latest.refreshLimit);
    }
  };

  useEffect(() => {
    if (viewerOpen || menu || selectedPhotos.length === 0) return undefined;
    const onKey = (event) => {
      if (!isTrashKey(event) || ignoreSelectionKey(event)) return;
      if (multi.selectedKeys.size && !document.activeElement?.closest?.('.image-selection-grid')) return;
      event.preventDefault();
      if (!event.repeat) void trashPhotos(selectedPhotos);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ignoreSelectionKey, menu, multi.selectedKeys.size, selectedPhotos, trashPhotos, viewerOpen]);

  const viewKind = origin?.viewKind || 'all';
  const fromFavorites = viewKind === 'favorites';
  const entrance = ENTRANCE[viewKind] || null;
  const crumbs = [{ label: fromFavorites ? '我的收藏' : 'Cos 图库', clickable: true }];
  if (!fromFavorites) crumbs.push({ label: viewKind === 'recent' ? '最近添加' : entrance?.label || '全部作品', clickable: true });
  if (origin?.entityName) crumbs.push({ label: origin.entityName, clickable: true });
  const handleCrumbClick = (index) => {
    if (index === 0) {
      onNavigate?.({ kind: fromFavorites ? 'favorites' : 'cos-home' });
      return;
    }
    if (index === 1 && viewKind === 'recent') {
      onNavigate?.({ kind: 'cos-home' });
      return;
    }
    if (index === 1) {
      if (entrance) onNavigate?.({ kind: entrance.kind });
      else onNavigate?.({ kind: 'cos-sets', viewKind: 'all' });
      return;
    }
    if (index === 2 && origin?.entityName) {
      onNavigate?.({
        kind: 'cos-sets',
        viewKind,
        entity: { id: origin.entityId || '', name: origin.entityName }
      });
    }
  };

  const controls = (
    <CosHeaderControls
      sortFields={COS_ALBUM_SORT_FIELDS}
      sort={sort}
      onSortChange={setSort}
      density={density}
      onDensityChange={setDensity}
      extra={(
        <>
          <div className="album-nav">
            <button className="icon-button" type="button" aria-label="上一套" disabled={!canPrev}
              onClick={() => goRelative(-1)}><ChevronLeftIcon /></button>
            <span className="album-pos">{position >= 0 ? `${position + 1} / ${queueLength}` : ''}</span>
            <button className="icon-button" type="button" aria-label="下一套" disabled={!canNext}
              onClick={() => goRelative(1)}><ChevronRightIcon /></button>
          </div>
          {!fromFavorites ? (
            <button className="icon-button" type="button" aria-label="随机一套" onClick={openRandom}>
              <ShuffleIcon />
            </button>
          ) : null}
          <button
            className={`icon-button${albumFavorited ? ' favorited' : ''}`}
            type="button"
            aria-label="收藏这个套图"
            aria-pressed={albumFavorited}
            onClick={() => albumEntry && toggleAlbum(albumEntry)}
          >
            <HeartIcon />
          </button>
          <button
            className={`icon-button${fit ? ' active' : ''}`}
            type="button"
            aria-label="完整显示"
            title={fit ? '完整显示（点击切换为铺满裁切）' : '完整显示'}
            aria-pressed={fit}
            onClick={() => setFit(!fit)}
          >
            <FitIcon />
          </button>
        </>
      )}
    />
  );

  const menuItems = (() => {
    const card = menu?.card;
    if (!card) return [];
    const image = card.payload.image;
    const paths = multi.selectedPaths.length >= 2 && multi.selectedKeys.has(card.key)
      ? multi.selectedPaths : [image.path];
    const imageEntry = {
      path: image.path,
      name: image.name,
      size: image.size,
      cosSetId: setId,
      lastModified: image.lastModified
    };
    return [
      { key: 'open', label: '打开', onSelect: () => openPhoto(card) },
      { key: 'copy-image', label: paths.length > 1 ? `复制 ${paths.length} 张原图` : '复制原图',
        onSelect: () => multi.copyFilesToClipboard(paths) },
      {
        key: 'copy-path',
        label: paths.length > 1 ? `复制 ${paths.length} 条路径` : '复制路径',
        onSelect: () => multi.copyPathsToClipboard(paths)
      },
      {
        key: 'favorite',
        label: isPhotoFavorited(image.path) ? '取消收藏' : '添加到收藏',
        onSelect: () => togglePhoto(imageEntry, albumPath, title)
      },
      {
        key: 'reveal',
        label: '在 Finder 中显示',
        onSelect: () => revealInFinder(image.path).catch(reason => setBatchMessage(reason.message))
      },
      {
        key: 'trash',
        label: '移到废纸篓',
        danger: true,
        onSelect: () => trashPhotos(multi.selectedKeys.has(card.key) ? multi.actionItems : [image])
      }
    ];
  })();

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
      <div className="folder-body">
        {error ? <div className="folder-state error">{error}</div> : null}
        {!error && cards.length === 0 ? (
          <div className="folder-state">
            {loading ? '读取中…' : (searchQuery ? `没有找到「${searchQuery}」` : '这套图里没有照片')}
          </div>
        ) : null}
        {cards.length > 0 ? (
          <VirtualGrid
            items={cards}
            onColumnsChange={setColumns}
            scrollToIndex={scrollRequest}
            selection={{ ...multi, clear: () => { multi.clear(); setSelectedKey(''); } }}
            minItemWidth={minItemWidth}
            hasMore={hasMore && !error}
            loadingMore={loading}
            onLoadMore={loadMore}
            renderItem={(card, width, coverHeight) => {
              const image = card.payload.image;
              const imageEntry = {
                path: image.path,
                name: image.name,
                size: image.size,
                cosSetId: setId,
                lastModified: image.lastModified
              };
              return (
                <GridCard
                  key={card.key}
                  dataKey={card.key}
                  width={width}
                  coverHeight={coverHeight}
                  selected={multi.selectedKeys.size ? multi.selectedKeys.has(card.key) : selectedKey === card.key}
                  contain={fit}
                  name={card.name}
                  showName={settings.showFilename}
                  meta={card.meta}
                  cover={<Thumb absolutePath={image.path} mtimeMs={image.mtimeMs} size={image.size} lastModified={image.lastModified} />}
                  favorited={isPhotoFavorited(image.path)}
                  onToggleFavorite={() => togglePhoto(imageEntry, albumPath, title)}
                  onClick={event => {
                    if (multi.handleClick(card.key, event)) setSelectedKey('');
                    else openPhoto(card);
                  }}
                  onContextMenu={(event) => setMenu({
                    point: { x: event.clientX, y: event.clientY },
                    card
                  })}
                  onDragStart={event => {
                    event.preventDefault();
                    if (event.target.closest?.('button') || batchInProgress.current) return;
                    startImageDrag(multi.selectedKeys.has(card.key) ? multi.selectedPaths : [image.path]);
                  }}
                />
              );
            }}
          />
        ) : null}
      </div>
      <StatusBar>{favoriteNotice || multi.message || batchMessage || (multi.selectedPaths.length ? `已选 ${multi.selectedPaths.length} 张` : null)}</StatusBar>
      <Menu
        open={Boolean(menu)}
        point={menu?.point}
        label="照片菜单"
        items={menuItems}
        onClose={() => setMenu(null)}
      />
      {viewerOpen ? (
        <ImageViewer
          images={viewerImages}
          initialIndex={viewerIndex}
          totalCount={total}
          hasMore={hasMore}
          onLoadMore={loadMore}
          title={title}
          albumPath={albumPath}
          albumName={title}
          onClose={closeViewer}
          onDeleted={(image) => removeDeletedImages([image.path])}
        />
      ) : null}
    </>
  );
}
