import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createTab, useTabPage } from './useTabSession';
import { openInNewWindow, selectDirectory, saveSourceRoot } from '../data/sources';
import useSearchDraft from '../hooks/useSearchDraft';
import { PagePreferencesContext, ScrollMemoryContext } from '../hooks/useScrollMemory';
import { getFavoritesView, getFolderView, setFavoritesView, setFolderView } from '../data/prefs';
import { recordFolderSnapshot } from '../data/recentLocations';
import RootsPage from '../features/roots/RootsPage';
import FolderPage from '../features/folder/FolderPage';
import { CosLibraryProvider } from '../features/cos/useCosLibrary';
import CosEntityPage from '../features/cos/CosEntityPage';
import CosSetListPage from '../features/cos/CosSetListPage';
import CosSetAlbumPage from '../features/cos/CosSetAlbumPage';
import FavoritesPage from '../features/favorites/FavoritesPage';
import parentLocation, { COS_ENTITY_PAGE_KINDS } from '../data/hierarchy';
import { appendTabVisit, cosListVariant } from '../data/tabBrowsing';
import { openFavoriteFolder } from '../data/favorites';
import { MenuCapabilitiesContext } from '../hooks/useMenuCapabilities';
import { SINGLETON_WORKS_ID } from '../../common/cosWorks';
import RecentComicsPage from '../features/recentComics/RecentComicsPage';
import { markRecentComicViewed } from '../data/recentComics';

const ROOTS = { kind: 'roots' };

function sameLocation(previous, target) {
  if (previous?.kind !== target.kind) return false;
  if (target.kind === 'folder') {
    return previous.sourceId === target.sourceId && (previous.relativePath || '') === (target.relativePath || '');
  }
  if (target.kind === 'cos-sets') {
    return (previous.viewKind || 'all') === (target.viewKind || 'all')
      && (previous.entity?.id || null) === (target.entity?.id || null)
      && Boolean(previous.fromOtherWorks) === Boolean(target.fromOtherWorks)
      && Boolean(previous.recentOnly) === Boolean(target.recentOnly);
  }
  return true;
}

/** The closures here always address one physical pane and one tab visit. */
export default function useBrowsePane(paneId, tab, { visible, focused,
  session, sources, sourceLoadState, settings, topLayer, bindTab, setMenu, setSourceError, upsertSource, showNotice, folderPinMenuItem
}) {
  const empty = !tab;
  const activeTab = tab || { id: `${paneId}:roots`, history: [ROOTS], historyIndex: 0 };
  const activeTabId = activeTab.id;
  const { setTabs } = session;
  const {
    location, searchQuery, setSearchQuery, setLocationQuery, pageKey, scrollMemory, pagePreferences, restoreCosList
  } = useTabPage(session, activeTab);
  const [pageCapabilities, setPageCapabilities] = useState(null);
  const [searchExpanded, setSearchExpanded] = useState(false);
  const search = useSearchDraft(location, activeTabId, searchQuery, setSearchQuery, focused && Boolean(topLayer));
  const source = location.kind === 'folder' ? sources.find(item => item.sourceId === location.sourceId) : null;
  const defaultViewMode = settings.defaultViewMode;
  const folderView = useMemo(() => source
    ? getFolderView(source.sourceId, location.relativePath || '', defaultViewMode) : defaultViewMode,
  [pageKey, source?.sourceId, defaultViewMode]);
  const favoritesView = useMemo(() => getFavoritesView() || defaultViewMode, [pageKey, defaultViewMode]);
  const [, rerender] = useState(0);
  const localView = pagePreferences.viewMode;
  const viewMode = localView || folderView;
  const favoritesViewMode = localView || favoritesView;
  const rememberView = mode => {
    pagePreferences.viewMode = mode;
    pagePreferences.onChange();
    rerender(revision => revision + 1);
  };
  const changeViewMode = mode => {
    rememberView(mode);
    if (source) setFolderView(source.sourceId, location.relativePath || '', mode);
  };
  const changeFavoritesViewMode = mode => {
    rememberView(mode);
    try {
      setFavoritesView(mode);
    } catch (_) {
      showNotice('无法记住收藏视图，本次仍可使用。');
    }
  };

  const navigationScope = useRef(null);
  useLayoutEffect(() => {
    if (!visible) return undefined;
    const scope = { tabId: activeTabId, entry: location, index: activeTab.historyIndex, requestId: 0 };
    navigationScope.current = scope;
    return () => { navigationScope.current = null; };
  }, [visible, activeTabId, activeTab.historyIndex, location]);

  // A result belongs to the exact visit that requested it, not merely to the
  // same path (the user may leave and return before IPC finishes).
  const requestNavigation = async (resolveTarget, openTarget) => {
    const scope = navigationScope.current;
    if (!isCurrentVisit()) return;
    const id = ++scope.requestId;
    const isCurrent = () => navigationScope.current === scope && scope.requestId === id;
    let target;
    try {
      target = await resolveTarget(isCurrent);
    } catch (error) {
      if (isCurrent()) throw error;
      return;
    }
    if (isCurrent() && target) openTarget(target);
  };

  const invalidateNavigation = () => {
    if (navigationScope.current) navigationScope.current.requestId += 1;
  };

  const isCurrentVisit = () => {
    const scope = navigationScope.current;
    return scope?.tabId === activeTabId && scope.entry === location && scope.index === activeTab.historyIndex;
  };

  useEffect(() => {
    setSearchExpanded(false);
  }, [location, activeTabId]);

  const navigate = (next, options = {}) => {
    if (!isCurrentVisit()) return;
    invalidateNavigation();
    if (options.newTab || empty) {
      if (next.origin?.visit) {
        // History indexes are local to each tab, but the captured list state travels with the album.
        next = { ...next, origin: { ...next.origin, visit: { ...next.origin.visit, external: true } } };
      }
      const tab = createTab(next);
      setTabs((prev) => [...prev, tab]);
      bindTab(paneId, tab.id);
      return;
    }
    setTabs(previous => previous.map(tab => tab.id === activeTabId ? appendTabVisit(tab, next) : tab));
  };

  const openFavorite = (queue, startIndex, step = 0) => requestNavigation(async isCurrent => {
    let skipped = 0;
    for (let index = startIndex; index >= 0 && index < queue.length && isCurrent(); index += step) {
      const item = queue[index];
      let target;
      try {
        if (item) target = await openFavoriteFolder(item.collection, item.id);
      } catch (error) {
        if (!step) throw error;
      }
      if (target && (target.kind === 'cos-set' || target.source)) {
        return { target, origin: { viewKind: 'favorites', queue, index }, name: item.name, skipped };
      }
      if (!step) break;
      skipped += 1;
    }
    if (!isCurrent()) return null;
    throw new Error(skipped ? `沿这个方向没有可打开的收藏（已跳过 ${skipped} 项）` : '收藏位置暂不可用，请重试');
  }, ({ target, origin, name, skipped }) => {
    if (skipped) showNotice(`已跳过 ${skipped} 项暂不可用的收藏`);
    if (target.kind === 'cos-set') {
      navigate({ kind: 'cos-set', setId: target.setId, name, origin });
    } else {
      upsertSource(target.source);
      navigate({ kind: 'folder', sourceId: target.source.sourceId, relativePath: target.relativePath, origin });
    }
  });

  const favoriteOrigin = location.origin?.viewKind === 'favorites' ? location.origin : null;
  const favoriteQueue = favoriteOrigin?.queue;
  const favoriteIndex = favoriteOrigin?.index;
  const favoriteNavigation = favoriteOrigin ? {
    index: favoriteIndex ?? -1,
    count: favoriteQueue?.length || 0,
    move: (step) => {
      const index = favoriteIndex + step;
      if (!favoriteQueue?.[index]) return;
      openFavorite(favoriteQueue, index, step).catch(error => showNotice(error.message));
    }
  } : null;

  const jumpToHistoryIndex = (index) => {
    if (!isCurrentVisit()) return;
    const target = Math.max(0, Math.min(activeTab.history.length - 1, index));
    if (target === activeTab.historyIndex) return;
    const origin = location.kind === 'cos-set' ? location.origin : null;
    const visit = origin?.visit;
    if (visit && !visit.external && target === visit.index
      && origin.list?.kind === 'cos-sets' && sameLocation(activeTab.history[target], origin.list)) {
      restoreCosList(origin.list, visit, location.options, origin.cardId);
    }
    invalidateNavigation();
    setTabs(prev => prev.map(tab => tab.id === activeTabId ? { ...tab, historyIndex: target } : tab));
  };

  // 打开文件夹：选目录 → 注册为照片来源 → 由用户选在当前标签/新标签/新窗口打开。
  const requestOpenFolder = async (anchor) => {
    if (!isCurrentVisit()) return;
    setMenu(null);
    try {
      await requestNavigation(async isCurrent => {
        const selectedPath = await selectDirectory();
        if (!selectedPath || !isCurrent()) return null;
        const registered = await saveSourceRoot(selectedPath);
        upsertSource(registered);
        return registered;
      }, registered => {
        setSourceError('');
        setMenu({ kind: 'open-folder', anchor, source: registered, navigate });
      });
    } catch (error) {
      setSourceError(error?.message || '打开文件夹失败');
    }
  };

  const searchAllWorks = () => {
    const target = { kind: 'cos-sets', viewKind: 'all' };
    setLocationQuery(target, searchQuery);
    navigate(target);
  };
  // Pre-Phase 2 sessions did not record the origin of Cos albums opened from favorites.
  let cosOrigin = location.origin;
  if (location.kind === 'cos-set' && !cosOrigin) {
    const history = activeTab.history;
    let index = activeTab.historyIndex - 1;
    while (index >= 0 && history[index].kind === 'cos-set') index -= 1;
    if (history[index]?.kind === 'favorites') cosOrigin = { viewKind: 'favorites' };
  }
  const effectiveLocation = cosOrigin === location.origin ? location : { ...location, origin: cosOrigin };
  const up = parentLocation(effectiveLocation);
  const goUp = () => {
    if (!up) return;
    const { history, historyIndex } = activeTab;
    let index = historyIndex - 1;
    if (up.kind === 'favorites') {
      while (index >= 0 && (history[index].origin?.viewKind === 'favorites'
        || (location.kind === 'cos-set' && history[index].kind === 'cos-set'))) index -= 1;
    } else if (location.kind === 'cos-set') {
      const visit = cosOrigin?.visit;
      if (visit) {
        index = !visit.external && visit.index < historyIndex ? visit.index : -1;
        if (up.kind === 'cos-sets' && !sameLocation(history[index], up)) {
          restoreCosList(up, visit, location.options, cosOrigin.cardId);
        }
      } else {
        // Older albums had no visit reference; consecutive album entries are peers, not parents.
        while (index >= 0 && history[index].kind === 'cos-set') index -= 1;
      }
    }
    if (sameLocation(history[index], up)) jumpToHistoryIndex(index);
    else navigate(up);
  };
  const navigateAncestor = target => sameLocation(up, target) ? goUp() : navigate(target);

  const openCosSet = (set, options, navigateOptions) => {
    const anchor = { cardId: set.id, paneId };
    window.dispatchEvent(new CustomEvent('pav:capture-scroll', { detail: anchor }));
    const { viewKind = 'all', entity, recentOnly, fromOtherWorks } = location;
    const list = { kind: 'cos-sets', viewKind, ...(entity ? { entity } : {}),
      ...(recentOnly ? { recentOnly } : {}), ...(fromOtherWorks ? { fromOtherWorks } : {}) };
    navigate({
      kind: 'cos-set',
      setId: set.id,
      name: set.displayName,
      options,
      origin: {
        viewKind,
        list,
        ...(options.type ? { type: options.type } : {}),
        cardId: set.id,
        visit: {
          index: activeTab.historyIndex,
          query: searchQuery,
          cardIndex: anchor.index,
          grid: scrollMemory.variants?.[cosListVariant(options)]?.grid || null
        }
      }
    }, navigateOptions);
  };


  const entityViewKind = COS_ENTITY_PAGE_KINDS.includes(location.kind) ? location.kind.slice(4) : null;
  const content = (
    <MenuCapabilitiesContext.Provider value={setPageCapabilities}>
    <CosLibraryProvider enabled={location.kind.startsWith('cos-')}>
    <PagePreferencesContext.Provider value={pagePreferences}>
    <ScrollMemoryContext.Provider key={pageKey} value={scrollMemory}>
    {location.kind === 'recent-comics' ? (
      <RecentComicsPage
        searchQuery={searchQuery}
        onOpenComic={item => navigate({ kind: 'folder', sourceId: item.sourceId, relativePath: item.relativePath, comicReadContext: { bookId: item.bookId, contentVersion: item.contentVersion } })}
        onOpenInNewTab={item => navigate({ kind: 'folder', sourceId: item.sourceId, relativePath: item.relativePath, comicReadContext: { bookId: item.bookId, contentVersion: item.contentVersion } }, { newTab: true })}
        onPin={item => folderPinMenuItem?.({ kind: 'folder', sourceId: item.sourceId, relativePath: item.relativePath })?.onSelect?.()}
      />
    ) : location.kind === 'favorites' ? (
      <FavoritesPage
        viewMode={favoritesViewMode}
        onOpenFolder={(_item, _collection, queue, index) => openFavorite(queue, index)}
      />
    ) : entityViewKind ? (
      <CosEntityPage
        kind={entityViewKind}
        searchQuery={searchQuery}
        onSearchAllWorks={searchAllWorks}
        onNavigate={goUp}
        onOpenEntity={(entity, navigateOptions) => navigate(entity.id === SINGLETON_WORKS_ID ? {
          kind: 'cos-other-works'
        } : {
          kind: 'cos-sets',
          viewKind: entityViewKind === 'other-works' ? 'works' : entityViewKind,
          entity,
          ...(entityViewKind === 'other-works' ? { fromOtherWorks: true } : {})
        }, navigateOptions || {})}
      />
    ) : location.kind === 'cos-sets' ? (
      <CosSetListPage
        viewKind={location.viewKind}
        recentOnly={location.recentOnly}
        fromOtherWorks={location.fromOtherWorks}
        entity={location.entity}
        onNavigate={navigateAncestor}
        searchQuery={searchQuery}
        onSearchAllWorks={searchAllWorks}
        onOpenSet={openCosSet}
        onOpenEntity={(viewKind, entity, navigateOptions) => navigate({
          kind: 'cos-sets',
          viewKind,
          entity
        }, navigateOptions || {})}
      />
    ) : location.kind === 'cos-set' ? (
      <CosSetAlbumPage
        selectionScope={activeTabId}
        setId={location.setId}
        setName={location.name}
        options={location.options || null}
        origin={cosOrigin || null}
        favoriteNavigation={favoriteNavigation}
        requestNavigation={requestNavigation}
        onNavigate={navigateAncestor}
        onOpenEntity={(viewKind, entity, navigateOptions) => navigate({
          kind: 'cos-sets',
          viewKind,
          entity
        }, navigateOptions || {})}
        searchQuery={searchQuery}
        onNavigateSet={(next) => navigate({
          kind: 'cos-set',
          setId: next.setId,
          name: next.name,
          options: next.options,
          origin: next.origin || cosOrigin || null
        })}
      />
    ) : location.kind === 'roots' ? (
      <RootsPage
        sources={sources}
        showSourceChoices={empty}
        onOpenLocation={(sourceId, relativePath) => navigate({
          kind: 'folder',
          sourceId,
          relativePath: relativePath || ''
        })}
        onOpenFolder={requestOpenFolder}
      />
    ) : source ? (
      <FolderPage
        selectionScope={activeTabId}
        watchPaneId={paneId}
        key={`${source.sourceId}:${location.relativePath}`}
        source={source}
        relativePath={location.relativePath || ''}
        onSnapshotReady={recordFolderSnapshot}
        viewMode={viewMode}
        onViewModeChange={changeViewMode}
        favoriteNavigation={favoriteNavigation}
        onOpenFavorites={favoriteOrigin ? goUp : undefined}
        onOpenOriginal={favoriteOrigin ? () => navigate({
          kind: 'folder', sourceId: source.sourceId, relativePath: location.relativePath
        }) : undefined}
        onOpenRoots={() => navigate({ kind: 'roots' })}
        searchQuery={searchQuery}
        onSearchChange={search.clear}
        folderPinMenuItem={folderPinMenuItem}
        onOpenInNewTab={(target) => navigate({
          kind: 'folder',
          sourceId: target.sourceId,
          relativePath: target.relativePath
        }, { newTab: true })}
        onOpenInNewWindow={(target) => {
          openInNewWindow({ sourceId: target.sourceId, relativePath: target.relativePath })
            .catch((error) => setSourceError(error?.message || '创建新窗口失败'));
        }}
        onOpenFolder={(relativePath) => navigate({
          kind: 'folder',
          sourceId: source.sourceId,
          relativePath,
          ...(favoriteOrigin ? { origin: favoriteOrigin } : {}),
          ...(location.comicReadContext && (relativePath === location.relativePath
            || relativePath.startsWith(`${location.relativePath}/`))
            ? { comicReadContext: location.comicReadContext } : {})
        })}
        comicReadContext={location.comicReadContext || null}
        onComicPresented={() => {
          const context = location.comicReadContext;
          if (context?.bookId && context.contentVersion) markRecentComicViewed(context.bookId, context.contentVersion).catch(() => {});
        }}
      />
    ) : (
      <div style={{ padding: 48, color: 'var(--text-dim)', textAlign: 'center', fontSize: 12.5 }}>
        {sourceLoadState === 'loading' ? '正在加载照片来源…'
          : sourceLoadState === 'ready' ? '照片来源已不存在，请从侧栏重新选择。'
            : null}
      </div>
    )}
    </ScrollMemoryContext.Provider>
    </PagePreferencesContext.Provider>
    </CosLibraryProvider>
    </MenuCapabilitiesContext.Provider>
  );
  return {
    activeTab, activeTabId: tab?.id, location, source, up, effectiveLocation,
    search, searchQuery, searchExpanded, setSearchExpanded, pageCapabilities,
    viewMode, favoritesViewMode, changeViewMode, changeFavoritesViewMode,
    navigate, jumpToHistoryIndex, goUp, requestOpenFolder, requestNavigation, content
  };
}
