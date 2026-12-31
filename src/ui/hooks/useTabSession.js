import { useEffect, useMemo, useRef, useState } from 'react';
import { cosListVariant, createSessionSerializer, decodeTabSnapshot, limitScrollMemories, pageIdentity, sameTabLocation } from '../data/tabBrowsing';
import { isCosPersonPage, normalizeCosPersonSetType } from '../data/prefs';

let tabSequence = 0;

export function createTabId() {
  tabSequence += 1;
  return `tab-${tabSequence}`;
}

export function createTab(location) {
  return { id: createTabId(), history: [location], historyIndex: 0 };
}

const TAB_SESSION_KEY = 'pav.tabs.v1';
const TAB_GROUP_KEY = 'pav.tabgroup.v1';

function resetDriftedPinnedTabs(session) {
  if (!session?.tabs) return session;
  return {
    ...session,
    tabs: session.tabs.map((tab) => {
      if (!tab?.pinned || !tab.pinnedHome) return tab;
      const current = tab.history?.[tab.historyIndex];
      if (sameTabLocation(current, tab.pinnedHome)) return tab;
      return { ...tab, history: [tab.pinnedHome], historyIndex: 0 };
    })
  };
}

function loadTabSession() {
  try {
    return resetDriftedPinnedTabs(decodeTabSnapshot(window.localStorage.getItem(TAB_SESSION_KEY), createTabId));
  } catch (_error) {
    return null;
  }
}

export default function useTabSession({ ephemeral, initialLocation }) {
  const [bootSession] = useState(() => ephemeral ? null : loadTabSession());
  const [tabs, setTabs] = useState(() => bootSession?.tabs ?? [createTab(initialLocation)]);
  const [activeTabId, setActiveTabId] = useState(() => bootSession?.activeTabId ?? tabs[0].id);
  const [pageQueries, setPageQueries] = useState(() => bootSession?.pageQueries || {});
  const scrollMemories = useRef(bootSession?.scrollMemories || new Map());
  const preferences = useRef(bootSession?.preferences || new Map());
  const [sessionWriteFailed, setSessionWriteFailed] = useState(false);
  const writeFailed = useRef(false);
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

  useEffect(() => {
    const retained = new Set(tabs.flatMap(tab => {
      const locations = tab.pinnedHome ? [...tab.history, tab.pinnedHome] : tab.history;
      return locations.map(entry => JSON.stringify([tab.id, pageIdentity(entry)]));
    }));
    for (const [key, memory] of scrollMemories.current) {
      if (!retained.has(JSON.parse(key)[0])) {
        scrollMemories.current.delete(key);
        dirtyTabs.current.add(memory.tabId);
      }
    }
    for (const key of preferences.current.keys()) {
      if (!retained.has(key)) {
        preferences.current.delete(key);
        dirtyTabs.current.add(JSON.parse(key)[0]);
      }
    }
    setPageQueries(prev => {
      const entries = Object.entries(prev).filter(([key]) => {
        if (retained.has(key)) return true;
        dirtyTabs.current.add(JSON.parse(key)[0]);
        return false;
      });
      return entries.length === Object.keys(prev).length ? prev : Object.fromEntries(entries);
    });
  }, [tabs]);

  const encodeSnapshot = () => {
    const activeIndex = Math.max(0, tabs.findIndex(tab => tab.id === activeTabId));
    return serializeSession.current(tabs, activeIndex, pageQueries, scrollMemories.current, dirtyTabs.current, preferences.current);
  };

  const saveTabGroup = () => {
    window.dispatchEvent(new Event('pav:capture-scroll'));
    window.localStorage.setItem(TAB_GROUP_KEY, encodeSnapshot());
  };

  const restoreTabGroup = () => {
    const raw = window.localStorage.getItem(TAB_GROUP_KEY);
    if (!raw) return false;
    const restored = decodeTabSnapshot(raw, createTabId);
    if (!restored) throw new Error('标签组格式无效');
    scrollMemories.current = restored.scrollMemories;
    preferences.current = restored.preferences;
    setPageQueries(restored.pageQueries);
    setTabs(restored.tabs);
    setActiveTabId(restored.activeTabId);
    return restored.activeTabId;
  };

  // Save from current refs, including hook mutations that do not cause an App render.
  saveSession.current = () => {
    if (ephemeral) return;
    try {
      window.localStorage.setItem(TAB_SESSION_KEY, encodeSnapshot());
      dirtyTabs.current.clear();
      if (writeFailed.current) {
        writeFailed.current = false;
        setSessionWriteFailed(false);
      }
    } catch (_error) {
      if (!writeFailed.current) {
        writeFailed.current = true;
        setSessionWriteFailed(true);
      }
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

  return {
    tabs, setTabs, activeTabId, setActiveTabId,
    pageQueries, setPageQueries, scrollMemories, preferences, dirtyTabs, scheduleSave,
    saveTabGroup, restoreTabGroup, sessionWriteFailed
  };
}

/** A page visit reads and writes the shared session using its own tab identity. */
export function useTabPage({ pageQueries, setPageQueries, scrollMemories, preferences, dirtyTabs, scheduleSave }, tab) {
  const activeTabId = tab.id;
  const location = tab.history[tab.historyIndex];
  const pageKey = JSON.stringify([activeTabId, pageIdentity(location)]);
  const searchQuery = pageQueries[pageKey] || '';
  const rememberQuery = (key, query) => {
    dirtyTabs.current.add(activeTabId);
    setPageQueries(prev => {
      if (query) return { ...prev, [key]: query };
      const { [key]: removed, ...remaining } = prev;
      return removed === undefined ? prev : remaining;
    });
  };
  const setSearchQuery = query => rememberQuery(pageKey, query);
  const setLocationQuery = (target, query) => rememberQuery(JSON.stringify([activeTabId, pageIdentity(target)]), query);
  const memoryKey = JSON.stringify([pageKey, searchQuery]);
  // An empty result never captures an anchor; only retain memory once it changes.
  const scrollMemory = useMemo(() => {
    const memory = scrollMemories.current.get(memoryKey) || { tabId: activeTabId };
    memory.onChange = () => {
      const memories = scrollMemories.current;
      const isNew = !memories.has(memoryKey);
      memories.delete(memoryKey);
      memories.set(memoryKey, memory);
      if (isNew) limitScrollMemories(memories, activeTabId);
      dirtyTabs.current.add(activeTabId);
      scheduleSave.current();
    };
    return memory;
  }, [memoryKey, activeTabId]);
  const pagePreferences = useMemo(() => {
    const preference = preferences.current.get(pageKey) || {};
    preference.onChange = () => {
      preferences.current.set(pageKey, preference);
      dirtyTabs.current.add(activeTabId);
      scheduleSave.current();
    };
    return preference;
  }, [pageKey, activeTabId]);

  const restoreCosList = (list, visit, options, cardId) => {
    const pageKey = JSON.stringify([activeTabId, pageIdentity(list)]);
    const query = visit.query || '';
    rememberQuery(pageKey, query);
    const restoreSort = !list.recentOnly && options?.sortBy && options?.sortDirection;
    const restoreType = options && isCosPersonPage(list.viewKind, list.entity?.id);
    if (restoreSort || restoreType) {
      preferences.current.set(pageKey, {
        ...preferences.current.get(pageKey),
        ...(restoreSort ? { cosSort: { field: options.sortBy, direction: options.sortDirection } } : {}),
        ...(restoreType ? { type: normalizeCosPersonSetType(options.type) } : {})
      });
    }
    if (options) {
      const key = JSON.stringify([pageKey, query]);
      const memory = scrollMemories.current.get(key);
      const variant = cosListVariant(options);
      if (visit.grid || memory?.variants?.[variant]) {
        const variants = { ...memory?.variants };
        if (visit.grid) {
          variants[variant] = {
            ...variants[variant], grid: visit.grid, returnCard: cardId ? { id: cardId, index: visit.cardIndex } : null
          };
        }
        else delete variants[variant];
        scrollMemories.current.set(key, { tabId: activeTabId, ...memory, variants });
        limitScrollMemories(scrollMemories.current, activeTabId);
      }
    }
  };

  return { location, searchQuery, setSearchQuery, setLocationQuery, pageKey, scrollMemory, pagePreferences, restoreCosList };
}
