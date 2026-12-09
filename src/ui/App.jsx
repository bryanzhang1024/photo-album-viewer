import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Toolbar from './shell/Toolbar';
import { CloseIcon, GridIcon, ListIcon, SearchIcon } from './icons';
import TabBar from './shell/TabBar';
import Sidebar from './shell/Sidebar';
import Menu from './components/Menu';
import useBreakpoint, { isNarrowBreakpoint } from './hooks/useBreakpoint';
import useSettings from './hooks/useSettings';
import useSearchDraft from './hooks/useSearchDraft';
import useTabSession, { createTab } from './hooks/useTabSession';
import { PagePreferencesContext, ScrollMemoryContext } from './hooks/useScrollMemory';
import {
  listSourceRoots, selectDirectory, saveSourceRoot, removeSourceRoot, reorderSourceRoots, openInNewWindow,
  resolveDroppedFolders, subscribeSourceRoots
} from './data/sources';
import { getFavoritesView, getFolderView, setFavoritesView, setFolderView } from './data/prefs';
import { recordFolderSnapshot } from './data/recentLocations';
import RootsPage from './features/roots/RootsPage';
import FolderPage from './features/folder/FolderPage';
import { CosLibraryProvider } from './features/cos/useCosLibrary';
import CosEntityPage from './features/cos/CosEntityPage';
import CosSetListPage from './features/cos/CosSetListPage';
import CosSetAlbumPage from './features/cos/CosSetAlbumPage';
import FavoritesPage from './features/favorites/FavoritesPage';
import useAppTheme from './hooks/useAppTheme';
import { invoke, CHANNELS } from './data/ipc';
import parentLocation, { cosLocationLabel } from './data/hierarchy';
import { cosListVariant } from './data/tabBrowsing';
import { isPortableRelativePath } from '../common/path-codec';
import { openFavoriteFolder } from './data/favorites';
import { toggleWindowFullscreen } from './data/window';
import { MenuCapabilitiesContext } from './hooks/useMenuCapabilities';
import { UILayersContext, useUILayers } from './hooks/useUILayers';
import { isEditable, isHandledKey, isPlainKey } from './hooks/interactionKeys';

/**
 * 4.1 外壳、导航与标签页。
 * 位置模型：{ kind: 'roots' | 'folder' | 'favorites' | 'cos-*' }。
 * 每个标签各自持有一份 history/historyIndex（Finder 式），前进后退只作用于当前标签。
 */

/** 次窗口从 URL 打开指定目录，不恢复或覆盖主窗口的标签。 */
export function getBrowseWindowStartup({ hash, search }) {
  const queryStart = hash.indexOf('?');
  const route = queryStart === -1 ? hash : hash.slice(0, queryStart);
  const params = new URLSearchParams(queryStart === -1 ? '' : hash.slice(queryStart + 1));
  const ephemeral = params.get('session') === 'ephemeral'
    || new URLSearchParams(search).get('session') === 'ephemeral';
  const sourceId = params.get('sourceId');
  const relativePath = params.get('relativePath');
  const initialLocation = ephemeral && route === '#/browse' && sourceId && isPortableRelativePath(relativePath)
    ? { kind: 'folder', sourceId, relativePath }
    : { kind: 'roots' };
  return { ephemeral, initialLocation };
}

function titleFor(location, sources) {
  if (location.kind === 'folder') {
    const source = sources.find((item) => item.sourceId === location.sourceId);
    const segments = String(location.relativePath || '').split('/').filter(Boolean);
    if (segments.length > 0) return segments[segments.length - 1];
    return source?.label || '文件夹';
  }
  if (location.kind === 'favorites') return '我的收藏';
  if (location.kind.startsWith('cos-') && location.kind !== 'cos-set') return cosLocationLabel(location) || '文件夹';
  if (location.kind === 'cos-set') return location.name || '套图';
  return '文件夹';
}

function sameLocation(previous, target) {
  if (previous?.kind !== target.kind) return false;
  if (target.kind === 'folder') {
    return previous.sourceId === target.sourceId && (previous.relativePath || '') === (target.relativePath || '');
  }
  if (target.kind === 'cos-sets') {
    return (previous.viewKind || 'all') === (target.viewKind || 'all')
      && (previous.entity?.id || null) === (target.entity?.id || null)
      && Boolean(previous.recentOnly) === Boolean(target.recentOnly);
  }
  return true;
}

export default function App({ startup = getBrowseWindowStartup(window.location) }) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const sidebarManuallyToggled = useRef(false);
  const [sources, setSources] = useState([]);
  const [sourceLoadState, setSourceLoadState] = useState('loading');
  const sourceRevision = useRef(0);
  const [sourceError, setSourceError] = useState('');
  const [viewMode, setViewMode] = useState('grid');
  const [favoritesViewOverride, setFavoritesViewOverride] = useState(getFavoritesView);
  const {
    tabs, setTabs, activeTabId, setActiveTabId, activeTab, location,
    searchQuery, setSearchQuery, setLocationQuery, pageKey, scrollMemory, pagePreferences,
    saveTabGroup: saveGroupSnapshot, restoreTabGroup: restoreGroupSnapshot, restoreCosList, sessionWriteFailed
  } = useTabSession(startup);
  const navigationScope = useRef(null);
  useLayoutEffect(() => {
    const scope = { tabId: activeTabId, entry: location, requestId: 0 };
    navigationScope.current = scope;
    return () => { navigationScope.current = null; };
  }, [activeTabId, activeTab.historyIndex, location]);

  // A result belongs to the exact visit that requested it, not merely to the
  // same path (the user may leave and return before IPC finishes).
  const requestNavigation = async (resolveTarget, openTarget) => {
    const scope = navigationScope.current;
    if (!scope || scope.tabId !== activeTabId || scope.entry !== location) return;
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

  const [menu, setMenu] = useState(null);
  const { registry: uiLayers, top: topLayer } = useUILayers();
  const [pageCapabilities, setPageCapabilities] = useState(null);
  const [searchExpanded, setSearchExpanded] = useState(false);
  const searchInputRef = useRef(null);
  const search = useSearchDraft(location, activeTabId, searchQuery, setSearchQuery, Boolean(topLayer));
  const breakpoint = useBreakpoint();
  const settings = useSettings();
  const favoritesViewMode = favoritesViewOverride || settings.defaultViewMode;
  const [notice, setNotice] = useState('');
  const noticeTimer = useRef(null);
  const showNotice = (message) => {
    clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = setTimeout(() => setNotice(''), 4500);
  };
  useEffect(() => () => clearTimeout(noticeTimer.current), []);
  useEffect(() => {
    const message = '无法保存浏览会话，可继续浏览，但重启可能丢失最近的位置。';
    if (sessionWriteFailed) showNotice(message);
    else setNotice(current => current === message ? '' : current);
  }, [sessionWriteFailed]);
  const changeFavoritesViewMode = mode => {
    setFavoritesViewOverride(mode);
    try {
      setFavoritesView(mode);
    } catch (_) {
      showNotice('无法记住收藏视图，本次仍可使用。');
    }
  };

  const source = location.kind === 'folder'
    ? sources.find((item) => item.sourceId === location.sourceId)
    : null;

  useEffect(() => {
    if (isNarrowBreakpoint(breakpoint)) {
      setSidebarCollapsed(true);
      sidebarManuallyToggled.current = false;
      return;
    }
    if (!sidebarManuallyToggled.current) setSidebarCollapsed(false);
  }, [breakpoint]);

  useAppTheme(settings.theme);

  useEffect(() => {
    let alive = true;
    const off = subscribeSourceRoots(({ revision, sources: roots }) => {
      if (!alive || revision <= sourceRevision.current) return;
      sourceRevision.current = revision;
      setSources(roots);
      setSourceLoadState('ready');
    });
    listSourceRoots()
      .then((roots) => {
        if (!alive || sourceRevision.current > 0) return;
        setSources(roots);
        setSourceLoadState('ready');
      })
      .catch((error) => {
        if (!alive || sourceRevision.current > 0) return;
        setSourceLoadState('failed');
        setSourceError(error?.message || '来源加载失败');
      });
    return () => {
      alive = false;
      off();
    };
  }, []);

  useLayoutEffect(() => {
    if (location.kind === 'folder' && source) {
      setViewMode(getFolderView(source.sourceId, location.relativePath || '', settings.defaultViewMode));
    }
  }, [location, source, settings.defaultViewMode]);

  useEffect(() => {
    setSearchExpanded(false);
  }, [location, activeTabId]);

  const changeViewMode = (mode) => {
    setViewMode(mode);
    if (location.kind === 'folder' && source) {
      setFolderView(source.sourceId, location.relativePath || '', mode);
    }
  };

  const navigate = (next, options = {}) => {
    invalidateNavigation();
    if (options.newTab) {
      if (next.origin?.visit) {
        // History indexes are local to each tab, but the captured list state travels with the album.
        next = { ...next, origin: { ...next.origin, visit: { ...next.origin.visit, external: true } } };
      }
      const tab = createTab(next);
      setTabs((prev) => [...prev, tab]);
      setActiveTabId(tab.id);
      return;
    }
    setTabs((prev) => prev.map((tab) => {
      if (tab.id !== activeTabId) return tab;
      const history = [...tab.history.slice(0, tab.historyIndex + 1), next];
      return { ...tab, history, historyIndex: history.length - 1 };
    }));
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

  const openHistoryMenu = (anchor) => setMenu({ kind: 'history', anchor });
  const goBack = () => jumpToHistoryIndex(activeTab.historyIndex - 1);
  const goForward = () => jumpToHistoryIndex(activeTab.historyIndex + 1);
  const openNewTab = () => navigate(effectiveLocation, { newTab: true });

  const selectTab = (id) => {
    if (id === activeTabId) return;
    invalidateNavigation();
    setActiveTabId(id);
  };

  const closeTab = (id) => {
    const index = tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    if (tabs.length === 1) {
      invalidateNavigation();
      const tab = createTab({ kind: 'roots' });
      setTabs([tab]);
      setActiveTabId(tab.id);
      return;
    }
    const next = tabs.filter((tab) => tab.id !== id);
    if (id === activeTabId) {
      selectTab(next[Math.max(0, index - 1)].id);
    }
    setTabs(next);
  };

  const closeOtherTabs = (id) => {
    const keep = tabs.find((tab) => tab.id === id);
    if (!keep) return;
    setTabs([keep]);
    selectTab(keep.id);
  };

  const closeTabsToRight = (id) => {
    const index = tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    const next = tabs.slice(0, index + 1);
    setTabs(next);
    if (!next.some((tab) => tab.id === activeTabId)) selectTab(id);
  };

  const reorderTabs = (sourceId, targetId) => {
    const from = tabs.findIndex((tab) => tab.id === sourceId);
    const to = tabs.findIndex((tab) => tab.id === targetId);
    if (from < 0 || to < 0 || from === to) return;
    const next = [...tabs];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setTabs(next);
  };

  const saveTabGroup = () => {
    try {
      saveGroupSnapshot();
      showNotice('已保存当前标签组');
    } catch (_error) {
      showNotice('保存标签组失败');
    }
  };

  const restoreTabGroup = () => {
    try {
      if (restoreGroupSnapshot()) {
        invalidateNavigation();
        showNotice('已恢复标签组');
      } else {
        showNotice('还没有保存过标签组');
      }
    } catch (_error) {
      showNotice('恢复标签组失败');
    }
  };

  const upsertSource = (nextSource) => {
    if (sourceRevision.current > 0) return; // A snapshot, including removals, is authoritative.
    setSources((prev) => {
      const exists = prev.some((item) => item.sourceId === nextSource.sourceId);
      return exists
        ? prev.map((item) => (item.sourceId === nextSource.sourceId ? nextSource : item))
        : [...prev, nextSource];
    });
  };

  // 打开文件夹：选目录 → 注册为照片来源 → 由用户选在当前标签/新标签/新窗口打开。
  const requestOpenFolder = async (anchor) => {
    setMenu(null);
    try {
      await requestNavigation(async () => {
        const selectedPath = await selectDirectory();
        if (!selectedPath) return null;
        const registered = await saveSourceRoot(selectedPath);
        upsertSource(registered);
        return registered;
      }, registered => {
        setSourceError('');
        setMenu({ kind: 'open-folder', anchor, source: registered });
      });
    } catch (error) {
      setSourceError(error?.message || '打开文件夹失败');
    }
  };

  const moveSource = async (orderedSourceIds) => {
    const revision = sourceRevision.current;
    try {
      const nextSources = await reorderSourceRoots(orderedSourceIds);
      if (sourceRevision.current === revision) setSources(nextSources);
      setSourceError('');
    } catch (error) {
      setSourceError(error?.message || '调整照片来源顺序失败');
    }
  };

  const requestRemoveSource = (targetSource, anchor) => {
    setMenu({ kind: 'remove-source', anchor, source: targetSource });
  };

  const confirmRemoveSource = async () => {
    const target = menu?.source;
    if (!target) return;
    try {
      await removeSourceRoot(target.sourceId);
      if (sourceRevision.current === 0) {
        setSources((prev) => prev.filter((item) => item.sourceId !== target.sourceId));
      }
      if (location.kind === 'folder' && location.sourceId === target.sourceId) {
        navigate({ kind: 'roots' });
      }
      setSourceError('');
    } catch (error) {
      setSourceError(error?.message || '移除照片来源失败');
    }
  };

  useEffect(() => {
    const onDragOver = (event) => {
      event.preventDefault();
    };
    const onDrop = async (event) => {
      event.preventDefault();
      const dropped = [...(event.dataTransfer?.files || [])]
        .map((file) => file.path)
        .filter(Boolean);
      if (dropped.length === 0) return;
      try {
        const { folders, rejected } = await resolveDroppedFolders(dropped);
        const registered = [];
        for (const folderPath of folders) {
          registered.push(await saveSourceRoot(folderPath));
        }
        registered.forEach((item) => upsertSource(item));
        if (rejected.length > 0) {
          setSourceError('只支持拖入文件夹');
        } else {
          setSourceError('');
        }
        registered.forEach((item) => {
          navigate({ kind: 'folder', sourceId: item.sourceId, relativePath: '' }, { newTab: true });
        });
      } catch (error) {
        setSourceError(error?.message || '拖入文件夹失败');
      }
    };
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    };
  }, [navigate]);

  const onSidebarNavigate = (key, anchor) => {
    if (key === 'folder') {
      navigate({ kind: 'roots' });
      return;
    }
    if (key === 'favorites') {
      navigate({ kind: 'favorites' });
      return;
    }
    if (key === 'cos-all') {
      navigate({ kind: 'cos-sets', viewKind: 'all' });
      return;
    }
    if (key === 'cos-characters') {
      navigate({ kind: 'cos-characters' });
      return;
    }
    if (key === 'cos-cosers') {
      navigate({ kind: 'cos-cosers' });
      return;
    }
    if (key === 'open-folder') {
      requestOpenFolder(anchor);
      return;
    }
    if (sources.some((item) => item.sourceId === key)) {
      navigate({ kind: 'folder', sourceId: key, relativePath: '' });
    }
  };

  const focusSearchInput = () => {
    const focus = () => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    if (searchInputRef.current) focus();
    else {
      setSearchExpanded(true);
      requestAnimationFrame(focus);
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
    const anchor = { cardId: set.id };
    window.dispatchEvent(new CustomEvent('pav:capture-scroll', { detail: anchor }));
    const { viewKind = 'all', entity, recentOnly } = location;
    const list = { kind: 'cos-sets', viewKind, ...(entity ? { entity } : {}), ...(recentOnly ? { recentOnly } : {}) };
    navigate({
      kind: 'cos-set',
      setId: set.id,
      name: set.displayName,
      options,
      origin: {
        viewKind,
        list,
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

  const closeCurrent = (wholeWindow = false) => {
    const layer = uiLayers.getTop();
    if (layer?.blocksClose) return;
    if (wholeWindow) window.close();
    else if (layer) layer.close();
    else if (tabs.length > 1) closeTab(activeTabId);
    else window.close();
  };

  const commandHandler = useRef(null);
  const keyHandler = useRef(null);
  keyHandler.current = (event) => {
    const cycleTab = (step) => {
      const index = tabs.findIndex((tab) => tab.id === activeTabId);
      if (index < 0) return;
      const next = (index + step + tabs.length) % tabs.length;
      selectTab(tabs[next].id);
    };
    if (isHandledKey(event) || (search.composing.current && event.target === searchInputRef.current)) return;
    const key = event.key.toLowerCase();
    const command = (event.metaKey || event.ctrlKey) && !event.altKey;
    if (command && (key === 'w' || (key === ',' && !event.shiftKey))) {
      event.preventDefault();
      if (event.repeat) return;
      const action = key === ',' ? 'open-settings' : event.shiftKey ? 'close-window' : 'close-tab';
      commandHandler.current({ command: action });
      return;
    }
    if (event.ctrlKey && event.metaKey && !event.altKey && !event.shiftKey && key === 'f') {
      event.preventDefault();
      if (!event.repeat) toggleWindowFullscreen();
      return;
    }
    const layer = uiLayers.getTop();
    const escape = key === 'escape' && isPlainKey(event) && !event.repeat;
    if (layer) {
      if (escape && layer.type !== 'viewer') {
        event.preventDefault();
        if (!layer.blocksClose) layer.close();
      }
      return;
    }

    if (escape) {
      if (isEditable(event.target) || isEditable(document.activeElement)) {
        event.preventDefault();
        if (document.activeElement === searchInputRef.current) search.stopEditing();
        document.activeElement?.blur();
        setSearchExpanded(false);
      } else if (up) {
        event.preventDefault();
        goUp();
      } else if (search.draft || searchQuery) {
        event.preventDefault();
        search.clear();
        setSearchExpanded(false);
      }
      return;
    }

    if (command && !event.shiftKey && key === 'f' && searchable) {
      event.preventDefault();
      if (!event.repeat) commandHandler.current({ command: 'focus-search' });
      return;
    }

    if (isEditable(event.target) || isEditable(document.activeElement)) return;
    if (isPlainKey(event) && (key === 'q' || key === 'e')) {
      event.preventDefault();
      if (!event.repeat) cycleTab(key === 'q' ? -1 : 1);
      return;
    }
    if (!command || event.repeat) return;
    if (event.shiftKey) {
      if (key === '{' || key === '[') {
        event.preventDefault();
        cycleTab(-1);
      } else if (key === '}' || key === ']') {
        event.preventDefault();
        cycleTab(1);
      }
      return;
    }
    if (key === '[' || key === ']') {
      event.preventDefault();
      commandHandler.current({ command: key === '[' ? 'back' : 'forward' });
    } else if (key === 'arrowup' && up) {
      event.preventDefault();
      commandHandler.current({ command: 'up' });
    }
  };
  useEffect(() => {
    const onKey = event => keyHandler.current(event);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Keyboard and native menu commands share the same close and navigation destinations.
  commandHandler.current = (payload) => {
    const command = payload?.command;
    if (command === 'open-settings' || command === 'open-shortcuts') {
      if (command === 'open-shortcuts') invoke(CHANNELS.OPEN_SETTINGS_WINDOW, 'shortcuts').catch(() => {});
      else invoke(CHANNELS.OPEN_SETTINGS_WINDOW).catch(() => {});
      return;
    }
    if (command === 'close-window' || command === 'close-tab') {
      closeCurrent(command === 'close-window');
      return;
    }
    const layer = uiLayers.getTop();
    const hasViewer = layer?.type === 'viewer';
    if (command === 'view-grid' && hasViewer) {
      window.dispatchEvent(new CustomEvent('pav:viewer-zoom', { detail: { command: 'zoom-actual' } }));
      return;
    }
    if (command === 'select-all') {
      if (!layer) {
        const selectText = window.dispatchEvent(new CustomEvent('pav:select-all-images', { cancelable: true }));
        if (selectText) document.execCommand?.('selectAll');
      } else if (isEditable(document.activeElement)) {
        document.execCommand?.('selectAll');
      }
      return;
    }
    if (layer) {
      const viewerCommands = ['copy', 'copy-path', 'zoom-in', 'zoom-out', 'zoom-reset'];
      if (!(hasViewer && viewerCommands.includes(command))) {
        if (command === 'copy' && isEditable(document.activeElement)) document.execCommand?.('copy');
        return;
      }
    }
    switch (command) {
      case 'new-tab':
        openNewTab();
        break;
      case 'new-window':
        if (location.kind === 'folder') {
          openInNewWindow({ sourceId: location.sourceId, relativePath: location.relativePath || '' })
            .catch((error) => setSourceError(error?.message || '创建新窗口失败'));
        } else {
          invoke(CHANNELS.CREATE_NEW_INSTANCE).catch(() => {});
        }
        break;
      case 'back':
        goBack();
        break;
      case 'forward':
        goForward();
        break;
      case 'up':
        goUp();
        break;
      case 'previous-set':
      case 'next-set':
        if (!isEditable(document.activeElement)) {
          const previous = command === 'previous-set';
          if (previous ? pageCapabilities?.previousSet : pageCapabilities?.nextSet) {
            pageCapabilities.moveAdjacent(previous ? -1 : 1);
          }
        }
        break;
      case 'open-folder':
        requestOpenFolder(null);
        break;
      case 'refresh':
        if (refreshable) window.dispatchEvent(new CustomEvent('pav:refresh'));
        break;
      case 'view-grid':
      case 'view-list': {
        if (!hasViewToggle) break;
        const mode = command === 'view-grid' ? 'grid' : 'list';
        if (location.kind === 'favorites') {
          changeFavoritesViewMode(mode);
        } else {
          changeViewMode(mode);
        }
        break;
      }
      case 'focus-search':
        if (searchable) focusSearchInput();
        break;
      case 'zoom-in':
      case 'zoom-out':
      case 'zoom-reset':
        window.dispatchEvent(new CustomEvent('pav:viewer-zoom', { detail: { command } }));
        break;
      case 'copy':
        if (isEditable(document.activeElement)) {
          document.execCommand?.('copy');
        } else if (hasViewer) {
          window.dispatchEvent(new CustomEvent('pav:copy-image'));
        } else if (window.dispatchEvent(new CustomEvent('pav:copy-selection', { cancelable: true })) && typeof document.execCommand === 'function') {
          document.execCommand('copy');
        }
        break;
      case 'copy-path':
        if (hasViewer) {
          window.dispatchEvent(new CustomEvent('pav:copy-image-path'));
        } else {
          window.dispatchEvent(new CustomEvent('pav:copy-selection-path', { cancelable: true }));
        }
        break;
      default:
        break;
    }
  };

  useEffect(() => {
    const api = window.electronAPI;
    if (typeof api?.on !== 'function') return undefined;
    const onCommand = (payload) => commandHandler.current?.(payload);
    const off = api.on(CHANNELS.MENU_COMMAND, onCommand);
    return () => {
      if (typeof off === 'function') off();
      else api.removeListener?.(CHANNELS.MENU_COMMAND, onCommand);
    };
  }, []);

  const searchableKinds = ['folder', 'cos-sets', 'cos-set', 'cos-characters', 'cos-cosers'];
  const searchable = searchableKinds.includes(location.kind) && (location.kind !== 'folder' || Boolean(source));
  const refreshable = location.kind === 'roots' || location.kind.startsWith('cos-')
    || (location.kind === 'folder' && Boolean(source));
  const searchPlaceholder = {
    folder: '搜索这个文件夹',
    'cos-set': '搜索套内照片文件名',
    'cos-characters': '搜索角色名称或别名',
    'cos-cosers': '搜索署名或别名',
    'cos-sets': location.entity ? '搜索此处的作品'
      : location.recentOnly ? '搜索最近添加的作品' : '搜索全部作品'
  }[location.kind];

  const isFavorites = location.kind === 'favorites';
  const hasViewToggle = (location.kind === 'folder' && Boolean(source)) || isFavorites;
  const toolbarViewMode = isFavorites ? favoritesViewMode : viewMode;
  const changeToolbarView = isFavorites ? changeFavoritesViewMode : changeViewMode;

  const lastMenuSnapshot = useRef('');
  useEffect(() => {
    const publish = () => {
      const viewer = topLayer?.type === 'viewer';
      const overlay = Boolean(topLayer);
      const editable = isEditable(document.activeElement);
      const state = {
        kind: location.kind,
        viewer,
        overlay,
        layer: topLayer?.type || null,
        closeBlocked: Boolean(topLayer?.blocksClose),
        singleTab: tabs.length === 1,
        back: activeTab.historyIndex > 0,
        forward: activeTab.historyIndex < activeTab.history.length - 1,
        up: Boolean(up),
        viewMode: hasViewToggle ? toolbarViewMode : null,
        search: searchable,
        refresh: refreshable,
        copyPath: viewer || (!editable && !!pageCapabilities?.copyPath),
        previousSet: !editable && !!pageCapabilities?.previousSet,
        nextSet: !editable && !!pageCapabilities?.nextSet
      };
      const fingerprint = JSON.stringify(state);
      if (fingerprint === lastMenuSnapshot.current) return;
      lastMenuSnapshot.current = fingerprint;
      invoke(CHANNELS.UPDATE_APP_MENU, state).catch(() => { lastMenuSnapshot.current = ''; });
    };
    publish();
    document.addEventListener('focusin', publish);
    document.addEventListener('focusout', publish);
    return () => {
      document.removeEventListener('focusin', publish);
      document.removeEventListener('focusout', publish);
    };
  }, [location.kind, tabs.length, activeTab.historyIndex, activeTab.history.length, Boolean(up),
    hasViewToggle, toolbarViewMode, searchable, refreshable, pageCapabilities, topLayer]);

  const menuItems = useMemo(() => {
    if (!menu) return [];
    if (menu.kind === 'open-folder') {
      const target = { kind: 'folder', sourceId: menu.source.sourceId, relativePath: '' };
      return [
        { key: 'current', label: '在当前标签页打开', onSelect: () => navigate(target) },
        { key: 'new-tab', label: '在新标签页打开', onSelect: () => navigate(target, { newTab: true }) },
        {
          key: 'new-window',
          label: '在新窗口中打开',
          onSelect: () => {
            openInNewWindow({ sourceId: menu.source.sourceId }).catch((error) => {
              setSourceError(error?.message || '创建新窗口失败');
            });
          }
        }
      ];
    }
    if (menu.kind === 'tab') {
      return [
        { key: 'other', label: '关闭其他标签页', onSelect: () => closeOtherTabs(menu.tabId) },
        { key: 'right', label: '关闭右侧标签页', onSelect: () => closeTabsToRight(menu.tabId) },
        { key: 'save-group', label: '保存当前标签组', onSelect: saveTabGroup },
        { key: 'restore-group', label: '恢复已保存标签组', onSelect: restoreTabGroup }
      ];
    }
    if (menu.kind === 'history') {
      const recent = [];
      for (let i = activeTab.historyIndex - 1; i >= 0 && recent.length < 10; i -= 1) {
        const entry = activeTab.history[i];
        recent.push({
          key: `h-${i}`,
          label: `${recent.length + 1}. ${titleFor(entry, sources)}`,
          onSelect: () => jumpToHistoryIndex(i)
        });
      }
      if (recent.length === 0) {
        recent.push({ key: 'empty', label: '还没有历史记录', disabled: true, onSelect: () => {} });
      }
      return recent;
    }
    if (menu.kind === 'remove-source') {
      return [
        {
          key: 'remove',
          label: `移除「${menu.source.label}」（不会删除磁盘文件）`,
          danger: true,
          onSelect: confirmRemoveSource
        }
      ];
    }
    return [];
  }, [menu, sources]);

  const sidebarLocation = location.kind === 'cos-set' ? up : location;
  const activeKey = (() => {
    switch (sidebarLocation?.kind) {
      case 'roots': return 'folder';
      case 'favorites': return 'favorites';
      case 'folder': return sidebarLocation.sourceId;
      case 'cos-characters':
      case 'cos-cosers': return sidebarLocation.kind;
      case 'cos-sets': return parentLocation(sidebarLocation)?.kind || 'cos-all';
      default: return undefined;
    }
  })();

  const tabItems = tabs.map((tab) => ({
    id: tab.id,
    title: titleFor(tab.history[tab.historyIndex], sources),
    active: tab.id === activeTabId
  }));

  return (
    <UILayersContext.Provider value={uiLayers}>
    <div className="app">
      <Toolbar
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={() => {
          // 窄窗里的临时展开/收起不改变宽窗的默认恢复规则。
          if (!isNarrowBreakpoint(breakpoint)) sidebarManuallyToggled.current = true;
          setSidebarCollapsed((value) => !value);
        }}
        canGoBack={activeTab.historyIndex > 0}
        canGoForward={activeTab.historyIndex < activeTab.history.length - 1}
        onBack={goBack}
        onForward={goForward}
        onBackLongPress={openHistoryMenu}
        right={searchable || hasViewToggle ? (
          <>
            {hasViewToggle ? (
              <div className="segmented">
                <button className="icon-button" type="button" aria-label="图标视图"
                  aria-pressed={toolbarViewMode === 'grid'} onClick={() => changeToolbarView('grid')}><GridIcon /></button>
                <button className="icon-button" type="button" aria-label="列表视图"
                  aria-pressed={toolbarViewMode === 'list'} onClick={() => changeToolbarView('list')}><ListIcon /></button>
              </div>
            ) : null}
            {searchable && ((breakpoint === 'compact' || breakpoint === 'small') && !searchExpanded && !search.draft && !searchQuery ? (
              <button
                className="icon-button"
                type="button"
                aria-label="搜索"
                onClick={focusSearchInput}
              >
                <SearchIcon />
              </button>
            ) : (
              <div className="cos-search toolbar-search">
                <SearchIcon />
                <input
                  type="search"
                  ref={searchInputRef}
                  value={search.draft}
                  aria-label={searchPlaceholder}
                  placeholder={searchPlaceholder}
                  onChange={search.change}
                  onCompositionStart={search.compositionStart}
                  onCompositionEnd={search.compositionEnd}
                />
                {search.draft ? <button type="button" className="icon-button search-clear"
                  aria-label="清除当前搜索" title="清除搜索" onClick={() => {
                    search.clear();
                    searchInputRef.current?.focus();
                  }}><CloseIcon /></button> : null}
              </div>
            ))}
          </>
        ) : null}
      />
      <TabBar
        tabs={tabItems}
        onSelect={selectTab}
        onClose={closeTab}
        onNew={openNewTab}
        onContextMenu={(event, id) => setMenu({ kind: 'tab', point: { x: event.clientX, y: event.clientY }, tabId: id })}
        onReorder={reorderTabs}
      />
      <div className="body">
        <Sidebar
          collapsed={sidebarCollapsed}
          sources={sources}
          sourceError={sourceError}
          active={activeKey}
          onNavigate={onSidebarNavigate}
          onRequestRemoveSource={requestRemoveSource}
          onReorderSource={moveSource}
        />
        <main className="main">
          {notice ? <div className="page-notice" role="status">{notice}</div> : null}
          <MenuCapabilitiesContext.Provider value={setPageCapabilities}>
          <CosLibraryProvider enabled={location.kind.startsWith('cos-')}>
          <PagePreferencesContext.Provider value={pagePreferences}>
          <ScrollMemoryContext.Provider key={pageKey} value={scrollMemory}>
          {location.kind === 'favorites' ? (
            <FavoritesPage
              viewMode={favoritesViewMode}
              onOpenFolder={(_item, _collection, queue, index) => openFavorite(queue, index)}
            />
          ) : location.kind === 'cos-characters' ? (
            <CosEntityPage
              kind="characters"
              searchQuery={searchQuery}
              onSearchAllWorks={searchAllWorks}
              onOpenEntity={(entity, navigateOptions) => navigate({
                kind: 'cos-sets',
                viewKind: 'characters',
                entity
              }, navigateOptions || {})}
            />
          ) : location.kind === 'cos-cosers' ? (
            <CosEntityPage
              kind="cosers"
              searchQuery={searchQuery}
              onSearchAllWorks={searchAllWorks}
              onOpenEntity={(entity, navigateOptions) => navigate({
                kind: 'cos-sets',
                viewKind: 'cosers',
                entity
              }, navigateOptions || {})}
            />
          ) : location.kind === 'cos-sets' ? (
            <CosSetListPage
              viewKind={location.viewKind}
              recentOnly={location.recentOnly}
              entity={location.entity}
              onNavigate={navigateAncestor}
              searchQuery={searchQuery}
              onSearchAllWorks={searchAllWorks}
              onOpenSet={openCosSet}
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
                ...(favoriteOrigin ? { origin: favoriteOrigin } : {})
              })}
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
        </main>
      </div>
      <Menu
        open={Boolean(menu)}
        anchor={menu?.anchor}
        point={menu?.point}
        items={menuItems}
        onClose={() => setMenu(null)}
        label={menu?.kind === 'remove-source' ? '移除照片来源'
          : (menu?.kind === 'tab' ? '标签页菜单'
            : (menu?.kind === 'history' ? '后退历史' : '选择打开方式'))}
      />
    </div>
    </UILayersContext.Provider>
  );
}
