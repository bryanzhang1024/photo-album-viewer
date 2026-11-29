import { useEffect, useRef, useState } from 'react';
import { createSessionSerializer, loadBrowsing } from '../data/tabBrowsing';

let tabSequence = 0;

export function createTabId() {
  tabSequence += 1;
  return `tab-${tabSequence}`;
}

export function createTab(location) {
  return { id: createTabId(), history: [location], historyIndex: 0 };
}

const TAB_SESSION_KEY = 'pav.tabs.v1';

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
        const id = createTabId();
        const historyIndex = Math.min(
          Math.max(0, Number(entry.historyIndex) || 0),
          entry.history.length - 1
        );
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

export default function useTabSession({ ephemeral, initialLocation }) {
  const [bootSession] = useState(() => ephemeral ? null : loadTabSession());
  const [tabs, setTabs] = useState(() => bootSession?.tabs ?? [createTab(initialLocation)]);
  const [activeTabId, setActiveTabId] = useState(() => bootSession?.activeTabId ?? tabs[0].id);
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

  // Save from current refs, including hook mutations that do not cause an App render.
  saveSession.current = () => {
    if (ephemeral) return;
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

  return {
    tabs, setTabs, activeTabId, setActiveTabId, activeTab, location,
    searchQuery, setSearchQuery, memoryKey, scrollMemory
  };
}
