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
import { imageTrashTarget, revealInFinder, trashBatchMessage, trashImage } from '../../data/files';
import { startImageDrag, subscribe, CHANNELS } from '../../data/ipc';
import {
  getSet, getSetImages, listSetIds, listRandomSetIds
} from '../../data/cos';
import { photoCardItems, setFavoriteEntry } from './cardItems';
import { buildAllEntityLinks } from './entityLinks';
import useSettings from '../../hooks/useSettings';
import useMenuCapabilities from '../../hooks/useMenuCapabilities';
import { useIgnoreSelectionKey } from '../../hooks/selectionKeys';
import { isTrashKey } from '../../hooks/interactionKeys';
import useGridSelection from './useGridSelection';
import useCosFavorites from './useCosFavorites';
import useCosAutoRefresh, { isCosIndexReady } from './useCosAutoRefresh';
import useWindowWidth from '../../hooks/useWindowWidth';
import useImageMultiSelection from '../../hooks/useImageMultiSelection';
import { COS_ALBUM_SORT_FIELDS, minWidthForDensity, useCosDensity, useCosFit, useCosHideSelfies, useCosSort } from './useCosPrefs';
import CosHeaderControls from './CosHeaderControls';
import { useDensityWheel } from '../../components/DensitySlider';
import { cosAncestors, cosLocationLabel } from '../../data/hierarchy';
import { loadThumbnailByPath, peekThumbnailByPath, retainThumbnailPath } from '../../data/thumbnails';
import './cos.css';

const PAGE_SIZE = 120;
/** 套内照片：网格 + 查看器；页头与文件夹照片层一致（上一套/下一套、收藏、完整显示、排序、密度）。 */
export default function CosSetAlbumPage({
  setId, setName, options = null, origin = null, onNavigateSet, onOpenEntity, onNavigate,
  searchQuery = '', selectionScope = '', favoriteNavigation, requestNavigation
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
  const [hideSelfies] = useCosHideSelfies();
  const { hideSelfies: _savedFilter, ...scopeOptions } = options || {};
  const queueOptions = hideSelfies ? { ...scopeOptions, hideSelfies: true } : scopeOptions;
  const queueKey = origin?.viewKind === 'favorites' ? null : JSON.stringify(queueOptions);
  const activeQueueKey = useRef(null);
  useLayoutEffect(() => {
    activeQueueKey.current = queueKey;
    return () => { activeQueueKey.current = null; };
  }, [queueKey]);
  const queue = resolvedQueue?.key === queueKey && resolvedQueue.setId === setId ? resolvedQueue : null;
  const setIds = queue?.ids || [];
  const position = favoriteNavigation?.index ?? setIds.indexOf(setId);
  const queueLength = favoriteNavigation?.count ?? setIds.length;
  const previousId = position < 0 ? queue?.previousId : setIds[position - 1];
  const nextId = position < 0 ? queue?.nextId : setIds[position + 1];
  const [menu, setMenu] = useState(null);
  const [entityMenu, setEntityMenu] = useState(null);
  const [batchMessage, setBatchMessage] = useState('');

  const [sort, setSort] = useCosSort(`set:${setId}`);
  const [density, setDensity] = useCosDensity();
  const windowWidth = useWindowWidth();
  const minItemWidth = minWidthForDensity(density, windowWidth);
  const onDensityWheel = useDensityWheel(density, setDensity);
  const [fit, setFit] = useCosFit(setId);
  const onIdlePrefetch = useCallback((slice, maxEdge) => {
    const releases = [];
    for (const card of slice) {
      const image = card.payload?.image;
      if (!image?.path || peekThumbnailByPath(image.path, image.mtimeMs, { size: image.size, maxEdge })) continue;
      releases.push(retainThumbnailPath(image.path));
      loadThumbnailByPath(image.path, undefined, 1, image.mtimeMs, { size: image.size, maxEdge }).catch(() => {});
    }
    return () => releases.forEach(release => release());
  }, []);
  const { isAlbumFavorited, isPhotoFavorited, toggleAlbum, togglePhoto, favoriteNotice } = useCosFavorites();
  const manualRefreshRef = useRef(null);
  const boundCopy = useRef(null);
  const generationRef = useRef(0);
  const loadingMoreRef = useRef(null);
  const reloadGeneration = useRef(null);
  const imageSnapshot = useRef(null);
  const randomPhotoRequest = useRef(null);
  const batchInProgress = useRef(false);
  const trashedSet = useRef(null);
  const showTrashed = useCallback(() => {
    trashedSet.current = setId;
    generationRef.current += 1;
    manualRefreshRef.current = null;
    reloadGeneration.current = null;
    imageSnapshot.current = null;
    loadingMoreRef.current = null;
    setSet(null);
    setImages([]);
    setTotal(0);
    setHasMore(false);
    setLoading(false);
    setViewerIndex(null);
    setMenu(null);
    setEntityMenu(null);
    setError('套图已移到废纸篓');
  }, [setId]);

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

  const readImages = useCallback(async (generation, requestedCount, {
    prefix = null, firstLimit = PAGE_SIZE, force = false, refreshIfMissing = true
  } = {}) => {
    let images = prefix ? [...prefix.images] : [];
    let snapshotRev = prefix?.snapshotRev;
    let locationId = prefix?.locationId;
    let record;
    let restarts = 0;
    let page;
    do {
      const offset = images.length;
      let limit = firstLimit;
      if (offset) limit = prefix && !restarts ? PAGE_SIZE : requestedCount() - offset;
      page = await fetchPage(offset, limit, !offset && !restarts && force, refreshIfMissing);
      if (generationRef.current !== generation) return null;
      if (page?.code === 'SET_TRASHED') {
        showTrashed();
        return null;
      }
      if (page?.success === false) throw new Error(page.error || '套图目录当前不可用');
      if (offset && page?.snapshotRev !== snapshotRev) {
        // Never append an offset from an older snapshot. Read the entire needed prefix again.
        if (++restarts > 3) throw new Error('套图正在变化，请重试');
        firstLimit = Math.max(firstLimit, images.length, requestedCount());
        images = [];
        continue;
      }
      if (!offset) {
        snapshotRev = page?.snapshotRev;
        locationId = page?.locationId;
        if (locationId) boundCopy.current = { setId, locationId };
        record = page?.set;
      }
      const entries = page?.images || [];
      images.push(...entries);
      if (!page?.hasMore || !entries.length || images.length >= requestedCount()) break;
    } while (true);
    return {
      images, snapshotRev, locationId, record,
      total: page?.totalCount || 0,
      hasMore: Boolean(page?.hasMore && page.images?.length)
    };
  }, [fetchPage, setId, showTrashed]);

  const applyImages = useCallback((snapshot) => {
    imageSnapshot.current = snapshot;
    setImages(snapshot.images);
    setTotal(snapshot.total);
    setHasMore(snapshot.hasMore);
  }, []);

  const reloadImages = useCallback(async (limit, force = false, refreshIfMissing = true) => {
    const generation = ++generationRef.current;
    if (force) manualRefreshRef.current = generation;
    reloadGeneration.current = generation;
    loadingMoreRef.current = null;
    setLoading(true);
    setError('');
    try {
      const snapshot = await readImages(generation, () => limit, { firstLimit: limit, force, refreshIfMissing });
      if (!snapshot || generationRef.current !== generation) return;
      trashedSet.current = null;
      applyImages(snapshot);
      const record = snapshot.record ?? await getSet(setId, snapshot.locationId).catch(() => null);
      if (generationRef.current === generation) setSet(record);
    } catch (reason) {
      if (generationRef.current === generation) {
        imageSnapshot.current = null;
        setImages([]);
        setTotal(0);
        setHasMore(false);
        setError(reason?.message || '读取失败');
      }
    } finally {
      if (manualRefreshRef.current === generation) manualRefreshRef.current = null;
      if (reloadGeneration.current === generation) reloadGeneration.current = null;
      if (generationRef.current === generation) setLoading(false);
    }
  }, [applyImages, readImages, setId]);

  const initialLimit = Math.max(PAGE_SIZE, scrollMemory?.grid?.count || 0);
  useLayoutEffect(() => {
    imageSnapshot.current = null;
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
  const onAutoRefresh = useCallback((update) => {
    const copy = boundCopy.current;
    if (update?.removedSetId === setId || (update?.trashed && copy?.setId === setId
      && update.locationId === copy.locationId)) {
      showTrashed();
      return;
    }
    if (trashedSet.current !== setId && manualRefreshRef.current === null) {
      reloadImages(refreshLimit, false, false);
    }
  }, [reloadImages, refreshLimit, setId, showTrashed]);
  const onManualRefresh = useCallback(() => {
    if (manualRefreshRef.current === null) reloadImages(refreshLimit, true);
  }, [reloadImages, refreshLimit]);
  useCosAutoRefresh(onAutoRefresh, onManualRefresh, { setId });

  useEffect(() => {
    if (!queueKey) return undefined;
    const query = JSON.parse(queueKey);
    let request = 0;
    const reloadQueue = async () => {
      const current = ++request;
      try {
        const result = await listSetIds(query);
        if (current !== request) return;
        const ids = Array.isArray(result) ? result : [];
        let previousId;
        let nextId;
        if (query.hideSelfies && ids.length && !ids.includes(setId)) {
          // A selfie already open stays visible. Use its original position only
          // as an anchor; the actual destinations must be in the filtered queue.
          const { hideSelfies: _filter, ...unfilteredQuery } = query;
          const unfiltered = await listSetIds(unfilteredQuery).catch(() => []);
          const anchor = Array.isArray(unfiltered) ? unfiltered.indexOf(setId) : -1;
          if (anchor >= 0) {
            const visible = new Set(ids);
            previousId = unfiltered.slice(0, anchor).reverse().find(id => visible.has(id));
            nextId = unfiltered.slice(anchor + 1).find(id => visible.has(id));
          }
        }
        if (current === request) setResolvedQueue({ key: queueKey, setId, ids, previousId, nextId });
      } catch {
        // Retain the last usable queue if the index is temporarily unavailable.
      }
    };
    reloadQueue();
    const offIndex = subscribe(CHANNELS.COS_LIBRARY_UPDATED, payload => {
      if (isCosIndexReady(payload)) reloadQueue();
    });
    const offSet = subscribe(CHANNELS.COS_SET_UPDATED, (update) => {
      if (update?.removedSetId) {
        setResolvedQueue(previous => previous?.key === queueKey ? {
          ...previous,
          ids: previous.ids.filter(id => id !== update.removedSetId),
          previousId: previous.previousId === update.removedSetId ? undefined : previous.previousId,
          nextId: previous.nextId === update.removedSetId ? undefined : previous.nextId
        } : previous);
      }
      reloadQueue();
    });
    return () => {
      request++;
      offIndex();
      offSet();
    };
  }, [queueKey, setId]);

  const navigateTo = useCallback(async (resolveId, targetOrigin = origin) => {
    const resolve = async () => {
      const targetId = await resolveId();
      if (!targetId || activeQueueKey.current !== queueKey) return null;
      const record = await getSet(targetId).catch(() => null);
      if (activeQueueKey.current !== queueKey) return null;
      return { setId: targetId, name: record?.displayName || '', options, origin: targetOrigin };
    };
    if (requestNavigation) await requestNavigation(resolve, onNavigateSet);
    else {
      const target = await resolve();
      if (target) onNavigateSet?.(target);
    }
  }, [requestNavigation, onNavigateSet, options, origin, queueKey]);

  const goRelative = useCallback((offset) => {
    if (favoriteNavigation) return favoriteNavigation.move(offset);
    const targetId = offset < 0 ? previousId : nextId;
    if (targetId) navigateTo(() => targetId);
  }, [favoriteNavigation, previousId, nextId, navigateTo]);

  const openRandom = () => {
    navigateTo(async () => {
      const pool = await listRandomSetIds(queueOptions).catch(() => []);
      if (!Array.isArray(pool)) return null;
      const candidates = pool.filter(id => id !== setId);
      return candidates[Math.floor(Math.random() * candidates.length)];
    });
  };

  const loadMore = useCallback((target = imageSnapshot.current?.images.length) => {
    const active = loadingMoreRef.current;
    if (active) {
      active.target = Math.max(active.target, target);
      return active.promise;
    }
    const generation = generationRef.current;
    const prefix = imageSnapshot.current;
    if (!prefix || reloadGeneration.current === generation || batchInProgress.current) return false;
    if (target < prefix.images.length) return prefix;
    if (!prefix.hasMore) return false;

    const request = { target };
    loadingMoreRef.current = request;
    setLoading(true);
    request.promise = (async () => {
      try {
        const snapshot = await readImages(generation, () => request.target + 1, { prefix });
        if (!snapshot || generationRef.current !== generation) return false;
        applyImages(snapshot);
        setError('');
        if (snapshot.record) setSet(snapshot.record);
        return snapshot;
      } catch {
        // The initiating surface owns the feedback (grid or viewer).
        return false;
      } finally {
        if (loadingMoreRef.current === request) {
          loadingMoreRef.current = null;
          setLoading(false);
        }
      }
    })();
    return request.promise;
  }, [applyImages, readImages]);

  const loadMoreInGrid = useCallback(async () => {
    const generation = generationRef.current;
    if (!imageSnapshot.current?.hasMore || reloadGeneration.current === generation || batchInProgress.current) return;
    if (!await loadMore() && generationRef.current === generation && !batchInProgress.current) {
      setError('加载后续图片失败，请刷新后重试');
    }
  }, [loadMore]);

  const openRandomPhoto = async () => {
    const generation = generationRef.current;
    const request = {};
    randomPhotoRequest.current = request;
    const target = Math.floor(Math.random() * total);
    const snapshot = target < images.length ? imageSnapshot.current : await loadMore(target);
    if (generationRef.current !== generation || randomPhotoRequest.current !== request) return;
    if (snapshot?.images.length) setViewerIndex(Math.min(target, snapshot.images.length - 1));
    else if (!batchInProgress.current) setError('加载随机图片失败，请刷新后重试');
  };

  const title = set?.displayName || setName || '套图';
  const countText = loading && images.length === 0
    ? '读取中…'
    : `${Number(total).toLocaleString('zh-CN')} 张照片`;
  const cards = useMemo(() => photoCardItems(images), [images]);
  const selectableImages = useMemo(() => cards.map(({ key, payload: { image } }) => ({
    key, path: image.path, size: image.size, mtimeMs: image.mtimeMs
  })), [cards]);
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
  const canPrev = favoriteNavigation ? position > 0 : Boolean(previousId);
  const canNext = favoriteNavigation ? position >= 0 && position < queueLength - 1 : Boolean(nextId);
  const albumEntry = setFavoriteEntry(set);
  const albumFavorited = albumEntry ? isAlbumFavorited(albumEntry.path, albumEntry.cosSetId) : false;
  const albumPath = albumEntry?.path || '';

  const openPhoto = useCallback((card) => {
    randomPhotoRequest.current = null;
    setViewerIndex(card.payload.index);
  }, []);
  const photoScope = JSON.stringify([selectionScope, setId, searchQuery, sort.field, sort.direction]);
  const { selectedKey, setSelectedKey, select, setColumns, scrollRequest } = useGridSelection({
    items: cards,
    scopeKey: photoScope,
    enabled: !viewerOpen && !menu && !entityMenu && !error,
    onOpen: openPhoto,
    onPreview: openPhoto,
    onRandom: openRandomPhoto,
    onNavigate: () => {
      randomPhotoRequest.current = null;
      multi.clear();
    },
    switchSet: goRelative
  });
  const multi = useImageMultiSelection({
    items: selectableImages,
    scopeKey: photoScope,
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
    select(cards[lastIndex].key, lastIndex, true);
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
    if (imageSnapshot.current) {
      applyImages({
        ...imageSnapshot.current,
        images: imageSnapshot.current.images.filter(image => !deleted.has(image.path)),
        total: Math.max(0, imageSnapshot.current.total - deleted.size)
      });
    }
    setLoading(false);
  }, [applyImages]);

  const selectedPhotos = multi.actionItems;
  const trashPhotos = async (photos) => {
    if (batchInProgress.current || !photos.length) return;
    const targets = new Map();
    for (const photo of photos) {
      if (!targets.has(photo.path)) targets.set(photo.path, imageTrashTarget(photo));
    }
    batchInProgress.current = true;
    let generation;
    const deleted = [];
    let skipped = 0;
    try {
      if (!await confirmAction(`将 ${targets.size} 张图片移到废纸篓？`, { confirmLabel: '移到废纸篓' })) return;
      // Cancel an in-flight append before the server's offsets begin changing.
      if (loadingMoreRef.current) {
        generationRef.current += 1;
        loadingMoreRef.current = null;
      }
      generation = generationRef.current;
      setLoading(true);
      setBatchMessage('正在移到废纸篓…');
      for (const [path, target] of targets) {
        const result = await trashImage(target).catch(() => null);
        if (result?.success) deleted.push(path);
        else if (result?.skipped) skipped += 1;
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
      setBatchMessage(trashBatchMessage(targets.size, deleted.length, skipped));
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
      event.preventDefault();
      if (!event.repeat) void trashPhotos(selectedPhotos);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ignoreSelectionKey, menu, selectedPhotos, trashPhotos, viewerOpen]);

  const fromFavorites = origin?.viewKind === 'favorites';
  const ancestors = cosAncestors({ kind: 'cos-set', origin });
  const crumbs = ancestors.map(parent => ({
    label: parent.recentOnly ? '全部作品 › 最近添加' : cosLocationLabel(parent),
    clickable: true
  }));
  const handleCrumbClick = (index) => onNavigate?.(ancestors[index]);

  const entityLinks = useMemo(() => (onOpenEntity && set ? buildAllEntityLinks(set) : []), [onOpenEntity, set]);
  const directEntityLinks = compactHeader ? [] : entityLinks.slice(0, 2);
  const overflowEntityLinks = compactHeader ? entityLinks : entityLinks.slice(2);
  const entityMenuItems = useMemo(() => entityLinks.map(link => ({
    key: `album-jump:${link.viewKind}:${link.entity.id}`,
    label: link.viewKind === 'cosers'
      ? `查看「${link.entity.name}」的全部作品`
      : `查看角色「${link.entity.name}」的全部作品`,
    onSelect: () => onOpenEntity?.(link.viewKind, link.entity)
  })), [entityLinks, onOpenEntity]);

  const controls = (
    <CosHeaderControls
      sortFields={COS_ALBUM_SORT_FIELDS}
      sort={sort}
      onSortChange={setSort}
      density={density}
      onDensityChange={setDensity}
      extra={(
        <>
          {entityLinks.length ? (
            <div className="cos-album-entities" aria-label="关联署名与角色">
              {directEntityLinks.map(link => (
                <button
                  key={`${link.viewKind}:${link.entity.id}`}
                  type="button"
                  className="cos-header-entity-link"
                  title={link.viewKind === 'cosers'
                    ? `查看「${link.entity.name}」的全部作品`
                    : `查看角色「${link.entity.name}」的全部作品`}
                  onClick={(event) => onOpenEntity?.(link.viewKind, link.entity, { newTab: event.metaKey || event.ctrlKey })}
                  onAuxClick={(event) => {
                    if (event.button !== 1) return;
                    event.preventDefault();
                    onOpenEntity?.(link.viewKind, link.entity, { newTab: true });
                  }}
                >
                  {link.entity.name}
                </button>
              ))}
              {overflowEntityLinks.length ? (
                <button
                  type="button"
                  className="cos-header-entity-link"
                  aria-label="查看关联署名与角色"
                  onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    setEntityMenu({ point: { x: rect.left, y: rect.bottom + 4 } });
                  }}
                >
                  {compactHeader ? '关联' : `+${overflowEntityLinks.length}`}
                </button>
              ) : null}
            </div>
          ) : null}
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
        {!viewerOpen && error ? <div className="folder-state error">{error}</div> : null}
        {!error && cards.length === 0 ? (
          <div className="folder-state">
            {loading ? '读取中…' : (searchQuery ? `没有找到「${searchQuery}」` : '这套图里没有照片')}
          </div>
        ) : null}
        {cards.length > 0 ? (
          <VirtualGrid
            items={cards}
            onIdlePrefetch={onIdlePrefetch}
            onColumnsChange={setColumns}
            onWheel={onDensityWheel}
            scrollToIndex={scrollRequest}
            selection={{ ...multi, clear: () => { multi.clear(); setSelectedKey(''); } }}
            minItemWidth={minItemWidth}
            hasMore={hasMore && !error && !viewerOpen}
            loadingMore={loading}
            onLoadMore={loadMoreInGrid}
            renderItem={(card, width, coverHeight, _index, thumbOptions) => {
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
                  cover={<Thumb absolutePath={image.path} mtimeMs={image.mtimeMs} size={image.size} lastModified={image.lastModified} maxEdge={thumbOptions?.maxEdge} priority={thumbOptions?.priority} fastScrolling={thumbOptions?.fastScrolling} />}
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
      <Menu
        open={Boolean(entityMenu)}
        point={entityMenu?.point}
        label="关联署名与角色"
        items={entityMenuItems}
        onClose={() => setEntityMenu(null)}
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
