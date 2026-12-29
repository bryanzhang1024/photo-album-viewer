import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Toolbar from './shell/Toolbar';
import { CloseIcon, GridIcon, ListIcon, SearchIcon } from './icons';
import TabBar from './shell/TabBar';
import Sidebar from './shell/Sidebar';
import PinnedSection from './shell/PinnedSection';
import usePinnedEntries from './hooks/usePinnedEntries';
import useSidebarRail from './hooks/useSidebarRail';
import { locationForPin, targetForLocation } from './data/pinnedEntries';
import { pinnedTargetKey } from '../common/pinned-target';
import Menu from './components/Menu';
import useBreakpoint, { isNarrowBreakpoint } from './hooks/useBreakpoint';
import useSettings from './hooks/useSettings';
import useTabSession, { createTab } from './hooks/useTabSession';
import useBrowsePane from './hooks/useBrowsePane';
import usePaneImageMove, { PaneImageMoveContext } from './hooks/usePaneImageMove';
import { isImageMoveDrag } from './data/imageMove';
import { assignTab, openSplit, PANE_IDS, selectPaneTab, singlePane, splitDirection, useMeasuredSize } from './hooks/usePaneLayout';
import BrowsePane from './shell/BrowsePane';
import {
  listSourceRoots, saveSourceRoot, removeSourceRoot, reorderSourceRoots, openInNewWindow,
  resolveDroppedFolders, subscribeSourceRoots, selectDirectory
} from './data/sources';
import useAppTheme from './hooks/useAppTheme';
import { invoke, CHANNELS } from './data/ipc';
import parentLocation, { cosAncestors, cosLocationLabel, COS_ENTITY_PAGE_KINDS } from './data/hierarchy';
import { isPortableRelativePath, resolvePortableRelativePath } from '../common/path-codec';
import { toggleWindowFullscreen } from './data/window';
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

function parentPathLabel(path) {
  if (typeof path !== 'string') return '';
  const segments = path.split('/').filter(Boolean);
  if (segments.length > 1) return segments.slice(0, -1).join(' / ');
  return path.startsWith('/') ? '/' : '';
}

function routeParentLabel(location) {
  if (location.kind === 'roots' || location.kind === 'favorites') return '浏览';
  if (!location.kind.startsWith('cos-')) return '';
  const parents = cosAncestors(location);
  const group = parents[0]?.kind === 'favorites' ? '浏览' : 'Cos 图库';
  return [group, ...parents.map(cosLocationLabel).filter(Boolean)].join(' / ');
}

export default function App({ startup = getBrowseWindowStartup(window.location) }) {
  const [sources, setSources] = useState([]);
  const [sourceLoadState, setSourceLoadState] = useState('loading');
  const sourceRevision = useRef(0);
  const [sourceError, setSourceError] = useState('');
  const session = useTabSession(startup);
  const {
    tabs, setTabs, setActiveTabId, sessionWriteFailed,
    saveTabGroup: saveGroupSnapshot, restoreTabGroup: restoreGroupSnapshot
  } = session;
  const [layout, setLayout] = useState(() => singlePane(session.activeTabId));
  const lastUsed = useRef([]);
  const activatePin = useRef(null);
  const [menu, setMenu] = useState(null);
  const { registry: uiLayers, top: topLayer } = useUILayers();
  const searchInputRef = useRef(null);
  const contentRef = useRef(null);
  const contentSize = useMeasuredSize(contentRef);
  const [direction, setDirection] = useState(null);
  useLayoutEffect(() => {
    setDirection(previous => splitDirection(contentSize, previous));
  }, [contentSize]);

  const breakpoint = useBreakpoint();
  const narrowSidebar = isNarrowBreakpoint(breakpoint);
  const sidebar = useSidebarRail(narrowSidebar, Boolean(menu) || topLayer?.type === 'menu');
  const settings = useSettings();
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
  const pins = usePinnedEntries(sources, showNotice);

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

  const bindTab = (paneId, id) => setLayout(previous => assignTab(previous, paneId, id));
  const paneOptions = {
    session, sources, sourceLoadState, settings, topLayer, bindTab, setMenu, setSourceError, upsertSource, showNotice, folderPinMenuItem: pinMenuItem
  };
  const tabInPane = paneId => tabs.find(tab => tab.id === layout.tabs[paneId]);
  const paneState = id => ({
    ...paneOptions, visible: layout.split || layout.primary === id, focused: layout.focus === id
  });
  const first = useBrowsePane('first', tabInPane('first'), paneState('first'));
  const second = useBrowsePane('second', tabInPane('second'), paneState('second'));
  const panes = { first, second };
  const imageMove = usePaneImageMove(layout.split, panes, uiLayers.getTop);
  const {
    activeTab, activeTabId, location, source, up, effectiveLocation, search, searchQuery,
    searchExpanded, setSearchExpanded, pageCapabilities, viewMode, favoritesViewMode,
    changeViewMode, changeFavoritesViewMode, navigate, jumpToHistoryIndex, goUp, requestOpenFolder, requestNavigation
  } = panes[layout.focus];

  useLayoutEffect(() => {
    if (!activeTabId) return;
    lastUsed.current = [activeTabId, ...lastUsed.current.filter(id => id !== activeTabId && tabs.some(tab => tab.id === id))];
    setActiveTabId(activeTabId);
  }, [activeTabId, tabs, setActiveTabId]);

  const focusPane = paneId => {
    if (uiLayers.getTop() || paneId === layout.focus) return;
    if (document.activeElement === searchInputRef.current) searchInputRef.current.blur();
    setLayout(previous => ({ ...previous, focus: paneId }));
  };

  const toggleSplit = () => {
    if (layout.split) {
      const keep = activeTabId ? layout.focus : PANE_IDS.find(id => layout.tabs[id]);
      setLayout(singlePane(layout.tabs[keep], keep));
      return;
    }
    const candidates = [...lastUsed.current, ...tabs.map(tab => tab.id)];
    const other = candidates.find(id => {
      if (id === activeTabId) return false;
      const tab = tabs.find(item => item.id === id);
      const entry = tab?.history[tab.historyIndex];
      return entry?.kind === 'folder' && (location.kind !== 'folder'
        || entry.sourceId !== location.sourceId || (entry.relativePath || '') !== (location.relativePath || ''));
    });
    setLayout(openSplit(layout, other || null));
  };

  const openHistoryMenu = (anchor) => setMenu({ kind: 'history', anchor });
  const goBack = () => jumpToHistoryIndex(activeTab.historyIndex - 1);
  const goForward = () => jumpToHistoryIndex(activeTab.historyIndex + 1);
  const openNewTab = () => navigate(effectiveLocation, { newTab: true });

  const selectTab = id => {
    if (id === activeTabId) return;
    if (document.activeElement === searchInputRef.current) searchInputRef.current.blur();
    setLayout(previous => selectPaneTab(previous, id));
  };

  const retainTabs = (next, preferredId) => {
    setTabs(next);
    setLayout(previous => {
      const retained = new Set(next.map(tab => tab.id));
      const assignments = { ...previous.tabs };
      for (const slot of PANE_IDS) if (!retained.has(assignments[slot])) assignments[slot] = null;
      const focus = previous.focus;
      if (!assignments[focus] && !Object.values(assignments).includes(preferredId)) {
        assignments[focus] = preferredId;
      }
      if (!previous.split) return singlePane(assignments[focus] || preferredId, focus);
      const other = PANE_IDS.find(slot => slot !== focus);
      return { ...previous, tabs: assignments, focus: !assignments[focus] && assignments[other] ? other : focus };
    });
  };

  const closeTab = id => {
    const index = tabs.findIndex(tab => tab.id === id);
    if (index < 0) return;
    const next = tabs.filter(tab => tab.id !== id);
    if (!next.length) next.push(createTab({ kind: 'roots' }));
    retainTabs(next, next[Math.max(0, index - 1)].id);
  };

  const closeOtherTabs = id => {
    const keep = tabs.find(tab => tab.id === id);
    if (keep) retainTabs([keep], id);
  };

  const closeTabsBelow = id => {
    const index = tabs.findIndex(tab => tab.id === id);
    if (index >= 0) retainTabs(tabs.slice(0, index + 1), id);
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
      const restoredId = restoreGroupSnapshot();
      if (restoredId) {
        setLayout(singlePane(restoredId, layout.focus));
        showNotice('已恢复标签组');
      } else {
        showNotice('还没有保存过标签组');
      }
    } catch (_error) {
      showNotice('恢复标签组失败');
    }
  };

  function upsertSource(nextSource) {
    if (sourceRevision.current > 0) return; // A snapshot, including removals, is authoritative.
    setSources((prev) => {
      const exists = prev.some((item) => item.sourceId === nextSource.sourceId);
      return exists
        ? prev.map((item) => (item.sourceId === nextSource.sourceId ? nextSource : item))
        : [...prev, nextSource];
    });
  }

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
      if (isImageMoveDrag(event)) return;
      const dropped = [...(event.dataTransfer?.files || [])]
        .map((file) => file.path)
        .filter(Boolean);
      if (dropped.length === 0) return;
      try {
        await requestNavigation(async isCurrent => {
          const { folders, rejected } = await resolveDroppedFolders(dropped);
          const registered = [];
          for (const folderPath of folders) {
            if (!isCurrent()) return null;
            registered.push(await saveSourceRoot(folderPath));
          }
          return { registered, rejected };
        }, ({ registered, rejected }) => {
          registered.forEach(upsertSource);
          setSourceError(rejected.length ? '只支持拖入文件夹' : '');
          registered.forEach(item => {
            navigate({ kind: 'folder', sourceId: item.sourceId, relativePath: '' }, { newTab: true });
          });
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
  }, [navigate, requestNavigation]);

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
    if (COS_ENTITY_PAGE_KINDS.includes(key)) {
      navigate({ kind: key });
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
  const closeCurrent = (wholeWindow = false) => {
    const layer = uiLayers.getTop();
    if (layer?.blocksClose) return;
    if (wholeWindow) window.close();
    else if (layer) layer.close();
    else if (layout.split && !activeTabId) toggleSplit();
    else if (tabs.length > 1 || layout.split) closeTab(activeTabId);
    else window.close();
  };

  const commandHandler = useRef(null);
  const keyHandler = useRef(null);
  keyHandler.current = (event) => {
    const cycleTab = (step) => {
      const index = tabs.findIndex((tab) => tab.id === activeTabId);
      const next = index < 0 ? (step > 0 ? 0 : tabs.length - 1) : (index + step + tabs.length) % tabs.length;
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
      if (sidebar.overlay) {
        event.preventDefault();
        sidebar.close();
      } else if (isEditable(event.target) || isEditable(document.activeElement)) {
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
    if (key === 'r' && refreshable) {
      event.preventDefault();
      commandHandler.current({ command: 'refresh' });
    } else if (key === '[' || key === ']') {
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
      if (!layer && !isEditable(document.activeElement)) {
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
        if (command === 'paste' && isEditable(document.activeElement)) {
          invoke(CHANNELS.PASTE_TEXT).catch(() => document.execCommand?.('paste'));
        }
        return;
      }
    }
    if (isEditable(document.activeElement)
      && ['back', 'forward', 'up', 'refresh', 'view-grid', 'view-list', 'copy-path'].includes(command)) return;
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
      case 'paste':
        if (isEditable(document.activeElement)) {
          invoke(CHANNELS.PASTE_TEXT).catch(() => document.execCommand?.('paste'));
        } else if (location.kind === 'folder' && source) {
          void imageMove.pasteFromClipboard(layout.focus, 'copy');
        }
        break;
      case 'move-paste':
        if (!isEditable(document.activeElement) && location.kind === 'folder' && source) {
          void imageMove.pasteFromClipboard(layout.focus, 'move');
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

  const searchableKinds = ['folder', 'cos-sets', 'cos-set', ...COS_ENTITY_PAGE_KINDS];
  const searchable = searchableKinds.includes(location.kind) && (location.kind !== 'folder' || Boolean(source));
  const refreshable = location.kind === 'roots' || location.kind.startsWith('cos-')
    || (location.kind === 'folder' && Boolean(source));
  const searchPlaceholder = {
    folder: '搜索这个文件夹',
    'cos-set': '搜索套内照片文件名',
    'cos-characters': '搜索角色名称或别名',
    'cos-cosers': '搜索署名或别名',
    'cos-works': '搜索原作名称',
    'cos-other-works': '搜索原作名称',
    'cos-styles': '搜索风格名称或别名',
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
        singleTab: !layout.split && tabs.length === 1,
        back: activeTab.historyIndex > 0,
        forward: activeTab.historyIndex < activeTab.history.length - 1,
        up: Boolean(up),
        viewMode: hasViewToggle ? toolbarViewMode : null,
        search: searchable,
        refresh: refreshable,
        editable,
        paste: !editable && location.kind === 'folder' && Boolean(source),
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
  }, [location.kind, Boolean(source), layout.split, tabs.length, activeTab.historyIndex, activeTab.history.length, Boolean(up),
    hasViewToggle, toolbarViewMode, searchable, refreshable, pageCapabilities, topLayer]);

  function pinMenuItem(targetLocation) {
    const target = targetForLocation(targetLocation, sources);
    if (!target) return null;
    const key = pinnedTargetKey(target);
    const existing = pins.entries.find(entry => pinnedTargetKey(entry.target) === key);
    return {
      key: 'pin',
      label: existing ? '取消常驻' : '设为常驻',
      disabled: pins.revision == null,
      onSelect: () => pins.mutate(existing
        ? { action: 'remove', id: existing.id }
        : { action: 'add', target, labelHint: { title: titleFor(targetLocation, sources) } }, pins.revision)
    };
  }

  const showPinMenu = (entry, anchor, point) => setMenu({ kind: 'pin', id: entry.id, anchor, point });

  activatePin.current = (entry, anchor, initiatingPane) => {
    if (layout.focus !== initiatingPane) return;
    if (!entry.available) {
      showPinMenu(entry, anchor);
      return;
    }
    const key = pinnedTargetKey(entry.target);
    const matches = candidate => pinnedTargetKey(targetForLocation(candidate, sources)) === key;
    if (matches(location)) return;
    const otherPane = PANE_IDS.find(id => id !== layout.focus);
    if (layout.split && layout.tabs[otherPane] && matches(panes[otherPane].location)) {
      selectTab(layout.tabs[otherPane]);
      return;
    }
    const matchingTab = tabs.find(tab => matches(tab.history[tab.historyIndex]));
    if (matchingTab) selectTab(matchingTab.id);
    else navigate(locationForPin(entry), { newTab: true });
  };

  const openPin = (entry, anchor) => {
    if (entry.target.kind !== 'folder') {
      activatePin.current(entry, anchor, layout.focus);
      return;
    }
    // A disk can disconnect without a source registry mutation. Check at use
    // time, and do not navigate if the initiating visit has since changed.
    void requestNavigation(pins.refresh, snapshot => {
      const current = snapshot.entries.find(item => item.id === entry.id);
      if (current) activatePin.current(current, anchor, layout.focus);
    });
  };

  const relinkPin = async (id, revision) => {
    try {
      const absolutePath = await selectDirectory();
      if (absolutePath) await pins.mutate({ action: 'relink', id, absolutePath }, revision);
    } catch (error) {
      showNotice(error.message || '无法重新定位常驻入口');
    }
  };

  const menuItems = (() => {
    if (!menu) return [];
    if (menu.kind === 'open-folder') {
      const target = { kind: 'folder', sourceId: menu.source.sourceId, relativePath: '' };
      return [
        { key: 'current', label: '在当前标签页打开', onSelect: () => menu.navigate(target) },
        { key: 'new-tab', label: '在新标签页打开', onSelect: () => menu.navigate(target, { newTab: true }) },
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
    if (menu.kind === 'pin') {
      const index = pins.entries.findIndex(entry => entry.id === menu.id);
      const entry = pins.entries[index];
      if (!entry) return [];
      const remove = () => pins.mutate({ action: 'remove', id: entry.id }, pins.revision);
      const move = (step) => {
        const ids = pins.entries.map(item => item.id);
        ids.splice(index, 1);
        ids.splice(index + step, 0, entry.id);
        pins.mutate({ action: 'reorder', ids }, pins.revision);
      };
      return [
        ...(!entry.available ? [
          { key: 'relink', label: '重新定位', onSelect: () => relinkPin(entry.id, pins.revision) }
        ] : []),
        { key: 'remove', label: entry.available ? '取消常驻' : '移除常驻', onSelect: remove },
        { key: 'up', label: '上移', disabled: index === 0, onSelect: () => move(-1) },
        { key: 'down', label: '下移', disabled: index === pins.entries.length - 1, onSelect: () => move(1) }
      ];
    }
    if (menu.kind === 'tab') {
      const tab = tabs.find(item => item.id === menu.tabId);
      const pin = tab && pinMenuItem(tab.history[tab.historyIndex]);
      return [
        ...(pin ? [pin] : []),
        { key: 'other', label: '关闭其他标签页', onSelect: () => closeOtherTabs(menu.tabId) },
        { key: 'below', label: '关闭下方标签页', onSelect: () => closeTabsBelow(menu.tabId) },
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
  })();

  const sidebarLocation = location.kind === 'cos-set' ? up : location;
  const activeKey = (() => {
    if (sidebarLocation?.kind === 'cos-other-works') return 'cos-works';
    if (COS_ENTITY_PAGE_KINDS.includes(sidebarLocation?.kind)) return sidebarLocation.kind;
    switch (sidebarLocation?.kind) {
      case 'roots': return 'folder';
      case 'favorites': return 'favorites';
      case 'folder': return sidebarLocation.sourceId;
      case 'cos-sets': return sidebarLocation.fromOtherWorks ? 'cos-works' : parentLocation(sidebarLocation)?.kind || 'cos-all';
      default: return undefined;
    }
  })();

  const visiblePaneIds = layout.split
    ? [layout.primary, PANE_IDS.find(id => id !== layout.primary)] : [layout.primary];

  const tabItems = tabs.map((tab) => {
    const current = tab.history[tab.historyIndex];
    const root = sources.find(item => item.sourceId === current.sourceId);
    const relativePath = current.relativePath ?? '';
    const folder = current.kind === 'folder';
    const absolutePath = folder && root && isPortableRelativePath(relativePath)
      ? resolvePortableRelativePath(root.rootPath, relativePath) : '';
    const title = titleFor(current, sources);
    const subtitle = folder ? parentPathLabel(absolutePath || relativePath) : routeParentLabel(current);
    return {
      id: tab.id, kind: current.kind, title, subtitle,
      path: absolutePath || [subtitle, title].filter(Boolean).join(' / '),
      active: tab.id === activeTabId
    };
  });

  const pinItems = pins.entries.map(entry => {
    const targetLocation = locationForPin(entry);
    const title = entry.labelHint.title || titleFor(targetLocation, sources);
    const absolutePath = entry.absolutePath || entry.labelHint.path;
    const subtitle = entry.target.kind === 'folder' ? parentPathLabel(absolutePath) : routeParentLabel(targetLocation);
    return { ...entry, title, subtitle, path: absolutePath || [subtitle, title].filter(Boolean).join(' / ') };
  });

  return (
    <UILayersContext.Provider value={uiLayers}>
    <div className="app">
      <Toolbar
        sidebarCollapsed={sidebar.rail && (!narrowSidebar || !sidebar.overlay)}
        sidebarToggleRef={sidebar.toggleRef}
        sidebarToggleLabel={narrowSidebar
          ? (sidebar.overlay ? '收起侧栏浮层' : '展开侧栏浮层')
          : (sidebar.rail ? '固定展开侧栏' : '自动收起侧栏')}
        onToggleSidebar={sidebar.toggle}
        canGoBack={activeTab.historyIndex > 0}
        canGoForward={activeTab.historyIndex < activeTab.history.length - 1}
        onBack={goBack}
        onForward={goForward}
        onBackLongPress={openHistoryMenu}
        split={layout.split}
        onToggleSplit={toggleSplit}
        canRefresh={refreshable && !topLayer}
        onRefresh={() => window.dispatchEvent(new CustomEvent('pav:refresh'))}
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
      <div className="body">
        <Sidebar
          rail={sidebar.rail}
          overlay={sidebar.overlay}
          events={sidebar.events}
          sources={sources}
          sourceError={sourceError}
          active={activeKey}
          onNavigate={onSidebarNavigate}
          onRequestRemoveSource={requestRemoveSource}
          onReorderSource={moveSource}
        >
          <PinnedSection
            entries={pinItems}
            revision={pins.revision}
            error={pins.loadError}
            onOpen={openPin}
            onContextMenu={showPinMenu}
            onReorder={(ids, revision) => pins.mutate({ action: 'reorder', ids }, revision)}
          />
          <TabBar
            tabs={tabItems}
            onSelect={selectTab}
            onClose={closeTab}
            onNew={openNewTab}
            onContextMenu={(event, id) => {
              const { clientX, clientY, currentTarget } = event;
              setMenu(clientX || clientY
                ? { kind: 'tab', tabId: id, point: { x: clientX, y: clientY } }
                : { kind: 'tab', tabId: id, anchor: currentTarget === document.activeElement ? currentTarget : null });
            }}
            onReorder={reorderTabs}
          />
        </Sidebar>
        <main ref={contentRef} className="browse-panes" data-split={layout.split} data-direction={direction || 'horizontal'}>
          {notice ? <div className="page-notice" role="status">{notice}</div> : null}
          {visiblePaneIds.map(id => (
            <BrowsePane
              key={id}
              id={id}
              primary={layout.primary === id}
              split={layout.split}
              focused={layout.focus === id}
              onFocus={focusPane}
              dropProps={imageMove.dropProps(id)}
              feedback={imageMove.feedback(id)}
            >
              <PaneImageMoveContext.Provider value={imageMove.context}>
                {panes[id].content}
              </PaneImageMoveContext.Provider>
            </BrowsePane>
          ))}
        </main>
      </div>
      <Menu
        open={Boolean(menu)}
        anchor={menu?.anchor}
        point={menu?.point}
        items={menuItems}
        onClose={() => setMenu(null)}
        label={{
          'remove-source': '移除照片来源', tab: '标签页菜单', history: '后退历史', pin: '常驻入口菜单'
        }[menu?.kind] || '选择打开方式'}
      />
    </div>
    </UILayersContext.Provider>
  );
}
