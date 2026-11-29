import React, { useEffect, useMemo, useRef, useState } from 'react';
import Toolbar from './shell/Toolbar';
import { GridIcon, ListIcon, SearchIcon } from './icons';
import TabBar from './shell/TabBar';
import Sidebar from './shell/Sidebar';
import Menu from './components/Menu';
import useBreakpoint, { isNarrowBreakpoint } from './hooks/useBreakpoint';
import useSettings from './hooks/useSettings';
import { ScrollMemoryContext } from './hooks/useScrollMemory';
import {
  listSourceRoots, selectDirectory, saveSourceRoot, removeSourceRoot, reorderSourceRoots, openInNewWindow,
  resolveDroppedFolders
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
import { applyTheme } from './data/settings';
import { invoke, CHANNELS } from './data/ipc';
import parentLocation from './data/hierarchy';
import { createSessionSerializer, loadBrowsing } from './data/tabBrowsing';
import { isPortableRelativePath } from '../common/path-codec';
import { getFavoriteCosSetId } from '../common/favorite-locator';

/**
 * 4.1 外壳、导航与标签页。
 * 位置模型：{ kind: 'roots' | 'folder' | 'favorites' | 'cos-*' }。
 * 每个标签各自持有一份 history/historyIndex（Finder 式），前进后退只作用于当前标签。
 */

let tabSequence = 0;

function createTab(location) {
  tabSequence += 1;
  return { id: `tab-${tabSequence}`, history: [location], historyIndex: 0 };
}

const TAB_SESSION_KEY = 'pav.tabs.v1';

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

/** 重启后恢复上次的标签：数量、顺序、当前标签、各自的历史位置。 */
function loadTabSession() {
  try {
    const raw = window.localStorage.getItem(TAB_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed?.tabs) || parsed.tabs.length === 0) return null;
    const pageQueries = {};
    const scrollMemories = new Map();
    const tabs = parsed.tabs
      .filter((entry) => Array.isArray(entry?.history) && entry.history.length > 0
        && entry.history.every((item) => item && typeof item.kind === 'string'))
      .map((entry) => {
        tabSequence += 1;
        const historyIndex = Math.min(
          Math.max(0, Number(entry.historyIndex) || 0),
          entry.history.length - 1
        );
        const id = `tab-${tabSequence}`;
        loadBrowsing(entry.browsing, id, pageQueries, scrollMemories);
        // A saved return jump is a completed navigation action, not a restart instruction.
        const history = entry.history.map(location => {
          if (location.kind !== 'cos-sets') return location;
          const { returnSetId, returnToken, ...rest } = location;
          return rest;
        });
        return { id, history, historyIndex };
      });
    if (tabs.length === 0) return null;
    const activeIndex = Math.min(Math.max(0, Number(parsed.activeIndex) || 0), tabs.length - 1);
    return { tabs, activeTabId: tabs[activeIndex].id, pageQueries, scrollMemories };
  } catch (_error) {
    return null;
  }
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

export default function App({ startup = getBrowseWindowStartup(window.location) }) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const sidebarManuallyToggled = useRef(false);
  const [sources, setSources] = useState([]);
  const [sourceError, setSourceError] = useState('');
  const [viewMode, setViewMode] = useState('grid');
  const [bootSession] = useState(() => startup.ephemeral ? null : loadTabSession());
  const [tabs, setTabs] = useState(() => bootSession?.tabs ?? [createTab(startup.initialLocation)]);
  const [activeTabId, setActiveTabId] = useState(() => bootSession?.activeTabId ?? tabs[0].id);
  const [menu, setMenu] = useState(null);
  const [pageQueries, setPageQueries] = useState(() => bootSession?.pageQueries || {});
  const scrollMemories = useRef(bootSession?.scrollMemories || new Map());
  const dirtyTabs = useRef(new Set());
  const serializeSession = useRef(null);
  if (!serializeSession.current) serializeSession.current = createSessionSerializer();
  const saveTimer = useRef(null);
  const saveSession = useRef(null);
  const scheduleSave = useRef(null);
  if (!scheduleSave.current) scheduleSave.current = () => {
    if (saveTimer.current === null) saveTimer.current = setTimeout(() => {
      saveTimer.current = null;
      saveSession.current?.();
    }, 250);
  };
  const [searchExpanded, setSearchExpanded] = useState(false);
  const searchInputRef = useRef(null);
  const breakpoint = useBreakpoint();
  const settings = useSettings();

  const activeTab = tabs.find((tab) => tab.id === activeTabId) || tabs[0];
  const location = activeTab.history[activeTab.historyIndex];
  const pageIdentity = location.kind === 'cos-sets' ? { kind: location.kind, viewKind: location.viewKind || 'all', entityId: location.entity?.id || null } : location;
  const pageKey = JSON.stringify([activeTabId, pageIdentity]);
  const searchQuery = pageQueries[pageKey] || '';
  const setSearchQuery = (query) => {
    dirtyTabs.current.add(activeTabId);
    setPageQueries((prev) => ({ ...prev, [pageKey]: query }));
  };
  const memoryKey = JSON.stringify([pageKey, searchQuery]);
  if (!scrollMemories.current.has(memoryKey)) {
    scrollMemories.current.set(memoryKey, {});
    dirtyTabs.current.add(activeTabId);
  }
  const scrollMemory = scrollMemories.current.get(memoryKey);
  scrollMemory.tabId = activeTabId;
  scrollMemory.onChange = () => {
    dirtyTabs.current.add(scrollMemory.tabId);
    scheduleSave.current();
  };
  const source = location.kind === 'folder'
    ? sources.find((item) => item.sourceId === location.sourceId)
    : null;

  useEffect(() => {
    const openTabs = new Set(tabs.map((tab) => tab.id));
    for (const [key, memory] of scrollMemories.current) {
      if (!openTabs.has(memory.tabId)) scrollMemories.current.delete(key);
    }
    setPageQueries((prev) => {
      const entries = Object.entries(prev).filter(([key]) => openTabs.has(JSON.parse(key)[0]));
      return entries.length === Object.keys(prev).length ? prev : Object.fromEntries(entries);
    });
  }, [tabs]);

  useEffect(() => {
    if (isNarrowBreakpoint(breakpoint)) {
      setSidebarCollapsed(true);
      sidebarManuallyToggled.current = false;
      return;
    }
    if (!sidebarManuallyToggled.current) setSidebarCollapsed(false);
  }, [breakpoint]);

  useEffect(() => {
    applyTheme(settings.theme);
    if (settings.theme === 'auto' && window.matchMedia) {
      const media = window.matchMedia('(prefers-color-scheme: light)');
      const handler = () => applyTheme('auto');
      media.addEventListener?.('change', handler);
      return () => media.removeEventListener?.('change', handler);
    }
    return undefined;
  }, [settings.theme]);

  useEffect(() => {
    let alive = true;
    listSourceRoots()
      .then((roots) => {
        if (alive) setSources(roots);
      })
      .catch((error) => {
        if (alive) setSourceError(error?.message || '来源加载失败');
      });
    return () => {
      alive = false;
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

  // Save from current refs, including hook mutations that do not cause an App render.
  saveSession.current = () => {
    if (startup.ephemeral) return;
    try {
      const activeIndex = Math.max(0, tabs.findIndex(tab => tab.id === activeTabId));
      window.localStorage.setItem(TAB_SESSION_KEY,
        serializeSession.current(tabs, activeIndex, pageQueries, scrollMemories.current, dirtyTabs.current));
      dirtyTabs.current.clear();
    } catch (_error) {
      // Failed writes leave the previous complete session intact; in-memory navigation continues.
    }
  };
  useEffect(() => { scheduleSave.current(); }, [tabs, activeTabId, pageQueries]);
  useEffect(() => {
    const flush = () => {
      // Capture before serializing, even when the final DOM scroll event was not delivered.
      window.dispatchEvent(new Event('pav:capture-scroll'));
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
      saveSession.current?.();
    };
    const hidden = () => { if (document.visibilityState === 'hidden') flush(); };
    window.addEventListener('beforeunload', flush);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      flush();
      window.removeEventListener('beforeunload', flush);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, []);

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
        id: (() => { tabSequence += 1; return `tab-${tabSequence}`; })(),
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

  // 拖动照片来源排序：先本地乐观更新，失败时回滚并提示。
  const moveSource = async (orderedSourceIds) => {
    const previous = sources;
    const byId = new Map(previous.map((source) => [source.sourceId, source]));
    const optimistic = orderedSourceIds.map((id) => byId.get(id)).filter(Boolean);
    setSources(optimistic);
    try {
      const nextSources = await reorderSourceRoots(orderedSourceIds);
      if (Array.isArray(nextSources) && nextSources.length > 0) setSources(nextSources);
      setSourceError('');
    } catch (error) {
      setSources(previous);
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
      setSources((prev) => prev.filter((item) => item.sourceId !== target.sourceId));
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
  useEffect(() => {
    const isEditable = (target) => {
      if (!target) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable;
    };
    const viewerOpen = () => Boolean(document.querySelector('[role="dialog"]'));
    // ⌘↑ 与 Esc 退层走同一个父级目标（文件夹与 Cos 各页都由 parentLocation 决定）。
    const goUp = () => {
      const target = parentLocation(location);
      if (!target) return;
      navigate(target);
    };
    const cycleTab = (step) => {
      const index = tabs.findIndex((tab) => tab.id === activeTabId);
      if (index < 0) return;
      const next = (index + step + tabs.length) % tabs.length;
      setActiveTabId(tabs[next].id);
    };
    const onKey = (event) => {
      // Esc 分层唯一入口：浮层（Menu 在捕获阶段已拦）→ 查看器（自己处理）→ 搜索框 → 上一层。
      // 选中态与页面级搜索词不单独占一层（B 方案）。
      if (event.key === 'Escape') {
        if (event.isComposing || event.defaultPrevented || event.repeat) return;
        if (viewerOpen()) return;
        const target = event.target;
        if (isEditable(target)) {
          event.preventDefault();
          if (target.value) {
            setSearchQuery('');
            setSearchExpanded(false);
            target.blur();
            return;
          }
          target.blur();
        }
        const up = parentLocation(location);
        if (!up) return;
        event.preventDefault();
        navigate(up);
        return;
      }
      // 查看器打开时，⌘[ ⌘] ⌘W ⌘F 等窗口级组合键不作用在背后的主窗口
      if (viewerOpen()) return;
      if (isEditable(event.target)) return;
      // 主浏览界面的单键标签切换；输入法、菜单及其他处理者优先。
      const plainKey = !(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey);
      const tabKey = event.key.toLowerCase();
      if (plainKey && (tabKey === 'q' || tabKey === 'e')) {
        if (event.isComposing || event.keyCode === 229 || event.defaultPrevented
          || document.querySelector('[role="menu"]')) return;
        event.preventDefault();
        cycleTab(tabKey === 'q' ? -1 : 1);
        return;
      }
      if (!(event.metaKey || event.ctrlKey)) return;
      const key = event.key;
      if (key === '{' || (key === '[' && event.shiftKey)) {
        event.preventDefault();
        cycleTab(-1);
        return;
      }
      if (key === '}' || (key === ']' && event.shiftKey)) {
        event.preventDefault();
        cycleTab(1);
        return;
      }
      if (key === '[') {
        event.preventDefault();
        goBack();
        return;
      }
      if (key === ']') {
        event.preventDefault();
        goForward();
        return;
      }
      if (key === 'ArrowUp') {
        if (viewerOpen()) return;
        event.preventDefault();
        goUp();
        return;
      }
      if (key.toLowerCase() === 'f') {
        if (viewerOpen()) return;
        event.preventDefault();
        focusSearchInput();
        return;
      }
      if (key === ',') {
        event.preventDefault();
        invoke(CHANNELS.OPEN_SETTINGS_WINDOW).catch(() => {});
        return;
      }
      if (key.toLowerCase() === 'w') {
        event.preventDefault();
        closeTab(activeTabId);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeTabId, tabs, location, activeTab.historyIndex]);

  // 菜单命令：通过 ref 持有最新处理器，避免 App 每次重渲染反复解绑/重绑 IPC 监听
  const menuCommandHandlerRef = useRef(null);
  menuCommandHandlerRef.current = (payload) => {
    const viewerCommands = new Set(['copy', 'copy-path', 'zoom-in', 'zoom-out', 'zoom-reset']);
    const command = payload?.command;
    const hasViewer = Boolean(document.querySelector('[role="dialog"]'));
    // 查看器打开时，导航/标签/视图类菜单命令不应作用到背后窗口
    if (hasViewer && !viewerCommands.has(command)) return;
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
      case 'close-tab':
        closeTab(activeTabId);
        break;
      case 'close-window':
        window.close();
        break;
      case 'open-settings':
        invoke(CHANNELS.OPEN_SETTINGS_WINDOW).catch(() => {});
        break;
      case 'open-folder':
        requestOpenFolder(null);
        break;
      case 'refresh':
        window.dispatchEvent(new CustomEvent('pav:refresh'));
        break;
      case 'view-grid':
      case 'view-list': {
        const mode = command === 'view-grid' ? 'grid' : 'list';
        if (location.kind === 'favorites') {
          window.dispatchEvent(new CustomEvent('pav:favorites-view-mode', { detail: mode }));
        } else {
          changeViewMode(mode);
        }
        break;
      }
      case 'focus-search':
        focusSearchInput();
        break;
      case 'zoom-in':
      case 'zoom-out':
      case 'zoom-reset':
        window.dispatchEvent(new CustomEvent('pav:viewer-zoom', { detail: { command } }));
        break;
      case 'copy':
        if (document.activeElement?.isContentEditable || document.activeElement?.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) {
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
  const searchable = searchableKinds.includes(location.kind);
  const searchPlaceholder = location.kind === 'folder'
    ? '搜索这个文件夹'
    : location.kind === 'cos-set' ? '搜索这个套图' : '搜索名称、角色、作品';

  const title = titleFor(location, sources);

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
        title={title}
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
        right={searchable ? (
          <>
            {location.kind === 'folder' ? (
              <div className="segmented">
                <button className="icon-button" type="button" aria-label="图标视图"
                  aria-pressed={viewMode === 'grid'} onClick={() => changeViewMode('grid')}><GridIcon /></button>
                <button className="icon-button" type="button" aria-label="列表视图"
                  aria-pressed={viewMode === 'list'} onClick={() => changeViewMode('list')}><ListIcon /></button>
              </div>
            ) : null}
            {(breakpoint === 'compact' || breakpoint === 'small') && !searchExpanded && !searchQuery ? (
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
            )}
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
          <ScrollMemoryContext.Provider key={memoryKey} value={scrollMemory}>
          {location.kind === 'favorites' ? (
            <FavoritesPage
              onOpenFolder={(item) => {
                const setId = getFavoriteCosSetId(item);
                if (setId) {
                  navigate({ kind: 'cos-set', setId, name: item.name, options: {} });
                } else {
                  navigate({
                    kind: 'folder',
                    sourceId: item.sourceId,
                    relativePath: item.relativePath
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
              origin={location.origin || null}
              onNavigate={navigate}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              onNavigateSet={(next) => navigate({
                kind: 'cos-set',
                setId: next.setId,
                name: next.name,
                options: next.options,
                origin: next.origin || location.origin || null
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
              照片来源已不存在，请从侧栏重新选择。
            </div>
          )}
          </ScrollMemoryContext.Provider>
        </main>
      </div>
      <Menu
        open={Boolean(menu)}
        anchor={menu?.anchor}
        items={menuItems}
        onClose={() => setMenu(null)}
        label={menu?.kind === 'remove-source' ? '移除照片来源'
          : (menu?.kind === 'tab' ? '标签页菜单'
            : (menu?.kind === 'history' ? '后退历史' : '选择打开方式'))}
      />
    </div>
  );
}
