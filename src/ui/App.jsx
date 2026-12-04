import React, { useEffect, useMemo, useRef, useState } from 'react';
import Toolbar from './shell/Toolbar';
import { GridIcon, ListIcon, SearchIcon } from './icons';
import TabBar from './shell/TabBar';
import Sidebar from './shell/Sidebar';
import Menu from './components/Menu';
import useBreakpoint, { isNarrowBreakpoint } from './hooks/useBreakpoint';
import useSettings from './hooks/useSettings';
import useTabSession, { createTab, createTabId } from './hooks/useTabSession';
import { ScrollMemoryContext } from './hooks/useScrollMemory';
import {
  listSourceRoots, selectDirectory, saveSourceRoot, removeSourceRoot, reorderSourceRoots, openInNewWindow,
  resolveDroppedFolders, subscribeSourceRoots
} from './data/sources';
import { getFolderView, setFolderView } from './data/prefs';
import { recordLocation } from './data/recentLocations';
import RootsPage from './features/roots/RootsPage';
import FolderPage from './features/folder/FolderPage';
import CosHomePage from './features/cos/CosHomePage';
import CosEntityPage from './features/cos/CosEntityPage';
import CosSetListPage from './features/cos/CosSetListPage';
import CosSetAlbumPage from './features/cos/CosSetAlbumPage';
import FavoritesPage from './features/favorites/FavoritesPage';
import useAppTheme from './hooks/useAppTheme';
import { invoke, CHANNELS } from './data/ipc';
import parentLocation from './data/hierarchy';
import { isPortableRelativePath } from '../common/path-codec';
import { openFavoriteFolder } from './data/favorites';
import { toggleWindowFullscreen } from './data/window';
import { MenuCapabilitiesContext } from './hooks/useMenuCapabilities';
import { isEditable, isHandledKey, isPlainKey, OVERLAY_SELECTOR, VIEWER_SELECTOR } from './hooks/interactionKeys';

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
  if (location.kind === 'cos-home') return 'Cos 图库';
  if (location.kind === 'cos-characters') return '按角色';
  if (location.kind === 'cos-cosers') return '按署名';
  if (location.kind === 'cos-sets') return location.entity?.name || '全部作品';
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
      && (previous.entity?.id || null) === (target.entity?.id || null);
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
  const [favoritesViewMode, setFavoritesViewMode] = useState('grid');
  const {
    tabs, setTabs, activeTabId, setActiveTabId, activeTab, location,
    searchQuery, setSearchQuery, memoryKey, scrollMemory
  } = useTabSession(startup);
  const [menu, setMenu] = useState(null);
  const [pageCapabilities, setPageCapabilities] = useState(null);
  const [searchExpanded, setSearchExpanded] = useState(false);
  const searchInputRef = useRef(null);
  const breakpoint = useBreakpoint();
  const settings = useSettings();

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

  useEffect(() => {
    if (location.kind === 'folder' && source) {
      setViewMode(getFolderView(source.sourceId, location.relativePath || '', settings.defaultViewMode));
    }
  }, [location, source, settings.defaultViewMode]);

  useEffect(() => {
    setSearchExpanded(false);
  }, [location]);

  // 「接着看」：记住每个来源最近打开的文件夹。返回/前进/恢复会话都会走到这里。
  useEffect(() => {
    if (location.kind !== 'folder') return;
    recordLocation(location.sourceId, location.relativePath || '');
  }, [location]);

  const changeViewMode = (mode) => {
    setViewMode(mode);
    if (location.kind === 'folder' && source) {
      setFolderView(source.sourceId, location.relativePath || '', mode);
    }
  };

  const navigate = (next, options = {}) => {
    if (location.kind === 'cos-set' && location.origin?.returnToken && next.kind === 'cos-sets' && next.entity?.id === location.origin.entityId) {
      next = { ...next, returnSetId: location.setId, returnToken: `${location.origin.returnToken}:${location.setId}` };
    }
    if (options.newTab) {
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

  const jumpToHistoryIndex = (targetIndex) => {
    setTabs((prev) => prev.map((tab) => (
      tab.id === activeTabId
        ? { ...tab, historyIndex: Math.min(tab.historyIndex, targetIndex) }
        : tab
    )));
  };

  const openHistoryMenu = (anchor) => {
    setMenu({ kind: 'history', anchor });
  };

  const goBack = () => {
    setTabs((prev) => prev.map((tab) => (
      tab.id === activeTabId
        ? { ...tab, historyIndex: Math.max(0, tab.historyIndex - 1) }
        : tab
    )));
  };

  const goForward = () => {
    setTabs((prev) => prev.map((tab) => (
      tab.id === activeTabId
        ? { ...tab, historyIndex: Math.min(tab.history.length - 1, tab.historyIndex + 1) }
        : tab
    )));
  };

  const openNewTab = () => {
    const tab = createTab(location);
    setTabs((prev) => [...prev, tab]);
    setActiveTabId(tab.id);
  };

  const selectTab = (id) => setActiveTabId(id);

  const closeTab = (id) => {
    const index = tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    if (tabs.length === 1) {
      const tab = createTab({ kind: 'roots' });
      setTabs([tab]);
      setActiveTabId(tab.id);
      return;
    }
    const next = tabs.filter((tab) => tab.id !== id);
    if (id === activeTabId) {
      setActiveTabId(next[Math.max(0, index - 1)].id);
    }
    setTabs(next);
  };

  const closeOtherTabs = (id) => {
    const keep = tabs.find((tab) => tab.id === id);
    if (!keep) return;
    setTabs([keep]);
    setActiveTabId(keep.id);
  };

  const closeTabsToRight = (id) => {
    const index = tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    const next = tabs.slice(0, index + 1);
    setTabs(next);
    if (!next.some((tab) => tab.id === activeTabId)) setActiveTabId(id);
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
      window.localStorage.setItem('pav.tabgroup.v1', JSON.stringify(tabs.map((tab) => ({
        history: tab.history,
        historyIndex: tab.historyIndex
      }))));
      setSourceError('已保存当前标签组');
    } catch (_error) {
      setSourceError('保存标签组失败');
    }
  };

  const restoreTabGroup = () => {
    try {
      const raw = window.localStorage.getItem('pav.tabgroup.v1');
      if (!raw) {
        setSourceError('还没有保存过标签组');
        return;
      }
      const saved = JSON.parse(raw);
      if (!Array.isArray(saved) || saved.length === 0) return;
      const restored = saved.map((entry) => ({
        id: createTabId(),
        history: entry.history,
        historyIndex: Math.min(entry.historyIndex, entry.history.length - 1)
      }));
      setTabs(restored);
      setActiveTabId(restored[0].id);
    } catch (_error) {
      setSourceError('恢复标签组失败');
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
      const selectedPath = await selectDirectory();
      if (!selectedPath) return;
      const registered = await saveSourceRoot(selectedPath);
      upsertSource(registered);
      setSourceError('');
      setMenu({ kind: 'open-folder', anchor, source: registered });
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
    if (key === 'cos') {
      navigate({ kind: 'cos-home' });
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
    const tryFocus = () => {
      const input = searchInputRef.current?.querySelector?.('input')
        || searchInputRef.current
        || document.querySelector('.cos-search input')
        || document.querySelector('input[type="search"]');
      if (input) {
        input.focus();
        if (typeof input.select === 'function') input.select();
        return true;
      }
      return false;
    };
    if (tryFocus()) return;
    setSearchExpanded(true);
    requestAnimationFrame(() => {
      tryFocus();
    });
  };
  // Pre-Phase 2 sessions did not record the origin of Cos albums opened from favorites.
  let cosOrigin = location.origin;
  if (location.kind === 'cos-set' && !cosOrigin) {
    const history = activeTab.history;
    let index = activeTab.historyIndex - 1;
    while (index >= 0 && history[index].kind === 'cos-set') index -= 1;
    if (history[index]?.kind === 'favorites') cosOrigin = { viewKind: 'favorites' };
  }
  const up = parentLocation(cosOrigin === location.origin ? location : { ...location, origin: cosOrigin });
  const goUp = () => {
    if (!up) return;
    if (sameLocation(activeTab.history[activeTab.historyIndex - 1], up)) goBack();
    else navigate(up);
  };

  const closeCurrent = () => {
    if (document.querySelector(VIEWER_SELECTOR)) {
      window.dispatchEvent(new CustomEvent('pav:close-viewer'));
    } else if (tabs.length > 1) {
      setMenu(null);
      closeTab(activeTabId);
    } else {
      window.close();
    }
  };

  useEffect(() => {
    const cycleTab = (step) => {
      const index = tabs.findIndex((tab) => tab.id === activeTabId);
      if (index < 0) return;
      const next = (index + step + tabs.length) % tabs.length;
      setActiveTabId(tabs[next].id);
    };
    const onKey = (event) => {
      if (isHandledKey(event)) return;
      const key = event.key.toLowerCase();
      const command = (event.metaKey || event.ctrlKey) && !event.altKey;
      if (command && (key === 'w' || (key === ',' && !event.shiftKey))) {
        event.preventDefault();
        if (event.repeat) return;
        if (key === ',') invoke(CHANNELS.OPEN_SETTINGS_WINDOW).catch(() => {});
        else if (event.shiftKey) window.close();
        else closeCurrent();
        return;
      }
      if (event.ctrlKey && event.metaKey && !event.altKey && !event.shiftKey && key === 'f') {
        event.preventDefault();
        if (!event.repeat) toggleWindowFullscreen();
        return;
      }
      if (document.querySelector(OVERLAY_SELECTOR)) return;

      if (key === 'escape' && isPlainKey(event) && !event.repeat) {
        if (searchQuery) {
          event.preventDefault();
          setSearchQuery('');
          setSearchExpanded(false);
          if (isEditable(event.target)) event.target.blur();
        } else if (up) {
          event.preventDefault();
          if (isEditable(event.target)) event.target.blur();
          goUp();
        }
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
      if (key === '[') {
        event.preventDefault();
        goBack();
      } else if (key === ']') {
        event.preventDefault();
        goForward();
      } else if (key === 'arrowup' && up) {
        event.preventDefault();
        goUp();
      } else if (key === 'f' && searchable) {
        event.preventDefault();
        focusSearchInput();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // 菜单命令：通过 ref 持有最新处理器，避免 App 每次重渲染反复解绑/重绑 IPC 监听
  const menuCommandHandlerRef = useRef(null);
  menuCommandHandlerRef.current = (payload) => {
    const command = payload?.command;
    if (command === 'open-settings' || command === 'open-shortcuts') {
      if (command === 'open-shortcuts') invoke(CHANNELS.OPEN_SETTINGS_WINDOW, 'shortcuts').catch(() => {});
      else invoke(CHANNELS.OPEN_SETTINGS_WINDOW).catch(() => {});
      return;
    }
    if (command === 'close-window') {
      window.close();
      return;
    }
    if (command === 'close-tab') {
      closeCurrent();
      return;
    }
    const hasViewer = Boolean(document.querySelector(VIEWER_SELECTOR));
    if (command === 'view-grid' && hasViewer) {
      window.dispatchEvent(new CustomEvent('pav:viewer-zoom', { detail: { command: 'zoom-actual' } }));
      return;
    }
    if (command === 'select-all') {
      const selectText = window.dispatchEvent(new CustomEvent('pav:select-all-images', { cancelable: true }));
      if (selectText) document.execCommand?.('selectAll');
      return;
    }
    if (document.querySelector(OVERLAY_SELECTOR)) {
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
          const step = command === 'previous-set' ? -1 : 1;
          window.dispatchEvent(new CustomEvent('pav:adjacent-set', { detail: { step } }));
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
          setFavoritesViewMode(mode);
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
    const onCommand = (payload) => menuCommandHandlerRef.current?.(payload);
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
  const searchPlaceholder = location.kind === 'folder'
    ? '搜索这个文件夹'
    : location.kind === 'cos-set' ? '搜索这个套图' : '搜索名称、角色、作品';

  const isFavorites = location.kind === 'favorites';
  const hasViewToggle = (location.kind === 'folder' && Boolean(source)) || isFavorites;
  const toolbarViewMode = isFavorites ? favoritesViewMode : viewMode;
  const changeToolbarView = isFavorites ? setFavoritesViewMode : changeViewMode;

  const lastMenuSnapshot = useRef('');
  useEffect(() => {
    const publish = () => {
      const viewer = Boolean(document.querySelector(VIEWER_SELECTOR));
      const overlay = Boolean(document.querySelector(OVERLAY_SELECTOR));
      const editable = isEditable(document.activeElement);
      const state = {
        kind: location.kind,
        viewer,
        overlay,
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
    const observer = new MutationObserver((records) => {
      const overlayChanged = records.some(({ addedNodes, removedNodes }) =>
        [...addedNodes, ...removedNodes].some((node) => node.nodeType === 1
          && (node.matches(OVERLAY_SELECTOR) || node.querySelector(OVERLAY_SELECTOR))));
      if (overlayChanged) publish();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener('focusin', publish);
    document.addEventListener('focusout', publish);
    return () => {
      observer.disconnect();
      document.removeEventListener('focusin', publish);
      document.removeEventListener('focusout', publish);
    };
  }, [location.kind, tabs.length, activeTab.historyIndex, activeTab.history.length, Boolean(up),
    hasViewToggle, toolbarViewMode, searchable, refreshable, pageCapabilities]);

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

  const activeKey = useMemo(() => {
    if (location.kind === 'roots') return 'folder';
    if (location.kind === 'favorites') return 'favorites';
    if (location.kind === 'folder') return location.sourceId;
    if (location.kind === 'cos-home') return 'cos';
    if (location.kind === 'cos-characters') return 'cos-characters';
    if (location.kind === 'cos-cosers') return 'cos-cosers';
    if (location.kind === 'cos-sets') {
      if (location.viewKind === 'characters') return 'cos-characters';
      if (location.viewKind === 'cosers') return 'cos-cosers';
      return 'cos-all';
    }
    return 'cos';
  }, [location]);

  const tabItems = tabs.map((tab) => ({
    id: tab.id,
    title: titleFor(tab.history[tab.historyIndex], sources),
    active: tab.id === activeTabId
  }));

  return (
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
            {searchable && ((breakpoint === 'compact' || breakpoint === 'small') && !searchExpanded && !searchQuery ? (
              <button
                className="icon-button"
                type="button"
                aria-label="搜索"
                onClick={() => {
                  setSearchExpanded(true);
                  requestAnimationFrame(() => {
                    searchInputRef.current?.querySelector('input')?.focus();
                  });
                }}
              >
                <SearchIcon />
              </button>
            ) : (
              <label className="cos-search toolbar-search" ref={searchInputRef}>
                <SearchIcon />
                <input
                  type="search"
                  value={searchQuery}
                  aria-label={searchPlaceholder}
                  placeholder={searchPlaceholder}
                  onChange={(event) => setSearchQuery(event.target.value)}
                />
              </label>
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
          <MenuCapabilitiesContext.Provider value={setPageCapabilities}>
          <ScrollMemoryContext.Provider key={memoryKey} value={scrollMemory}>
          {location.kind === 'favorites' ? (
            <FavoritesPage
              viewMode={favoritesViewMode}
              onOpenFolder={async (item, collection) => {
                const target = await openFavoriteFolder(collection, item.id);
                if (!target) throw new Error('收藏位置暂不可用，请重试');
                if (target.kind === 'cos-set') {
                  navigate({ kind: 'cos-set', setId: target.setId, name: item.name, options: {}, origin: { viewKind: 'favorites' } });
                } else if (target.source) {
                  upsertSource(target.source);
                  navigate({
                    kind: 'folder',
                    sourceId: target.source.sourceId,
                    relativePath: target.relativePath
                  });
                }
              }}
            />
          ) : location.kind === 'cos-home' ? (
            <CosHomePage onNavigate={navigate} />
          ) : location.kind === 'cos-characters' ? (
            <CosEntityPage
              kind="characters"
              onNavigate={navigate}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              onOpenEntity={(entity, navigateOptions) => navigate({
                kind: 'cos-sets',
                viewKind: 'characters',
                entity
              }, navigateOptions || {})}
            />
          ) : location.kind === 'cos-cosers' ? (
            <CosEntityPage
              kind="cosers"
              onNavigate={navigate}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              onOpenEntity={(entity, navigateOptions) => navigate({
                kind: 'cos-sets',
                viewKind: 'cosers',
                entity
              }, navigateOptions || {})}
            />
          ) : location.kind === 'cos-sets' ? (
            <CosSetListPage
              returnSetId={location.returnSetId}
              returnToken={location.returnToken}
              viewKind={location.viewKind}
              entity={location.entity}
              onNavigate={navigate}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              onOpenSet={(set, options, navigateOptions) => navigate({
                kind: 'cos-set',
                setId: set.id,
                name: set.displayName,
                options,
                origin: {
                  viewKind: location.viewKind || 'all',
                  entityId: location.entity?.id || null,
                  entityName: location.entity?.name || '',
                  ...(location.viewKind === 'cosers' ? { returnToken: Date.now() } : {})
                }
              }, navigateOptions || {})}
            />
          ) : location.kind === 'cos-set' ? (
            <CosSetAlbumPage
              selectionScope={activeTabId}
              setId={location.setId}
              setName={location.name}
              options={location.options || null}
              origin={cosOrigin || null}
              onNavigate={navigate}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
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
              relativePath={location.relativePath}
              viewMode={viewMode}
              onViewModeChange={changeViewMode}
              siblings={location.siblings || null}
              onOpenRoots={() => navigate({ kind: 'roots' })}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              onOpenInNewTab={(target) => navigate({
                kind: 'folder',
                sourceId: target.sourceId,
                relativePath: target.relativePath
              }, { newTab: true })}
              onOpenInNewWindow={(target) => {
                openInNewWindow({ sourceId: target.sourceId, relativePath: target.relativePath })
                  .catch((error) => setSourceError(error?.message || '创建新窗口失败'));
              }}
              onOpenFolder={(relativePath, context) => navigate({
                kind: 'folder',
                sourceId: source.sourceId,
                relativePath,
                siblings: context?.siblings || null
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
  );
}
