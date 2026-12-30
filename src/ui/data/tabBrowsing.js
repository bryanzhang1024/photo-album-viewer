import { RECENT_COS_OPTIONS } from '../../common/cosFirstIntake';
import { defaultSortDirection, isCosPersonPage, normalizeCosPersonSetType } from './prefs';
import { COS_ENTITY_PAGE_KINDS } from './hierarchy';

export function pageIdentity(location) {
  const { kind } = location;
  if (kind === 'folder') {
    return { kind, sourceId: location.sourceId, relativePath: location.relativePath || '' };
  }
  if (kind === 'recent-comics') return { kind };
  if (kind === 'cos-sets') {
    return {
      kind, viewKind: location.viewKind || 'all', entityId: location.entity?.id || location.entityId || null,
      ...(location.recentOnly ? { recentOnly: true } : {})
    };
  }
  if (kind === 'cos-set') return { kind, setId: location.setId };
  return { kind };
}

export function sameTabLocation(left, right) {
  return Boolean(left && right
    && JSON.stringify(pageIdentity(left)) === JSON.stringify(pageIdentity(right))
    && Boolean(left.fromOtherWorks) === Boolean(right.fromOtherWorks));
}

export function appendTabVisit(tab, location) {
  const history = [...tab.history.slice(0, tab.historyIndex + 1), location];
  return { ...tab, history, historyIndex: history.length - 1 };
}

// Keep the existing sort-variant keys so old list anchors still restore.
export function cosListVariant({ sortBy, sortDirection, type, hideSelfies }) {
  const variant = [{ field: sortBy, direction: sortDirection }, normalizeCosPersonSetType(type)];
  if (hideSelfies === true) variant.push(true);
  return JSON.stringify(variant);
}

/** Optional tab-session extension. Keep the old navigation schema readable by older apps. */
function snapshot(value) {
  if (!value || typeof value.anchor !== 'string'
    || !Number.isSafeInteger(value.index) || value.index < 0
    || !Number.isSafeInteger(value.count) || value.count <= value.index
    || !Number.isFinite(value.top) || value.top < 0
    || !Number.isFinite(value.offset)) return null;
  return { anchor: value.anchor, index: value.index, count: value.count, top: value.top, offset: value.offset };
}

const MAX_SCROLL_MEMORIES = 96;
const MAX_SCROLL_VARIANTS = 16;

function cleanPreferences(value, identity) {
  const clean = {};
  const sort = value?.cosSort;
  const sortFields = COS_ENTITY_PAGE_KINDS.includes(identity?.kind)
    ? ['name', 'setCount']
    : ['intakeAt', 'mediaDate', 'name', 'imageCount', 'lastModified', 'size'];
  if (sort?.field === 'sourceOrder') {
    const field = identity?.kind === 'cos-sets' && isCosPersonPage(identity.viewKind, identity.entityId)
      ? 'intakeAt' : 'name';
    clean.cosSort = { field, direction: defaultSortDirection(field) };
  } else if (sortFields.includes(sort?.field)
    && ['asc', 'desc'].includes(sort.direction)) {
    clean.cosSort = { field: sort.field, direction: sort.direction };
  }
  if (['grid', 'list'].includes(value?.viewMode)) clean.viewMode = value.viewMode;
  if (['folders', 'images'].includes(value?.favoriteCategory)) clean.favoriteCategory = value.favoriteCategory;
  if (identity?.kind === 'cos-cosers' && typeof value?.likedOnly === 'boolean') clean.likedOnly = value.likedOnly;
  if (identity?.kind === 'cos-sets' && isCosPersonPage(identity.viewKind, identity.entityId)) {
    const type = normalizeCosPersonSetType(value?.type);
    if (type) clean.type = type;
  }
  if (identity?.kind === 'cos-characters' && typeof value?.characterPinnedOnly === 'boolean') {
    clean.characterPinnedOnly = value.characterPinnedOnly;
  }
  if (identity?.kind === 'recent-comics') {
    if (['recent', 'unread', 'all'].includes(value?.recentComicsMode)) clean.recentComicsMode = value.recentComicsMode;
    if (typeof value?.recentComicsRangeId === 'string' && value.recentComicsRangeId) clean.recentComicsRangeId = value.recentComicsRangeId;
  }
  if (identity?.kind === 'recent-comics') {
    if (['recent', 'unread', 'all'].includes(value?.recentComicsMode)) clean.recentComicsMode = value.recentComicsMode;
    if (value?.recentComicsRangeId === null || typeof value?.recentComicsRangeId === 'string') {
      clean.recentComicsRangeId = value.recentComicsRangeId;
    }
  }
  return clean;
}

function cleanMemory(value, identity, includeVariants = true) {
  const clean = {};
  if (!value || typeof value !== 'object') return clean;
  for (const slot of ['grid', 'list']) {
    const saved = snapshot(value[slot]);
    if (saved) clean[slot] = saved;
  }
  const { characterPinnedOnly, type, ...legacyPreferences } = cleanPreferences(value, identity);
  Object.assign(clean, legacyPreferences);
  if (typeof value.likedOnly === 'boolean') clean.likedOnly = value.likedOnly;
  if (includeVariants && value.variants && typeof value.variants === 'object') {
    const variants = Object.entries(value.variants)
      .map(([key, memory]) => [key, cleanMemory(memory, identity, false)])
      .filter(([, memory]) => Object.keys(memory).length)
      .slice(-MAX_SCROLL_VARIANTS);
    if (variants.length) clean.variants = Object.fromEntries(variants);
  }
  return clean;
}

function encodeLocations(history, pinnedHome, referenceQueue) {
  const queues = new Map();
  const encode = location => {
    const origin = location.origin;
    if (origin?.viewKind !== 'favorites' || !Array.isArray(origin.queue)) return location;
    const { queue, ...entry } = origin;
    const [json, queueId] = referenceQueue(queue);
    queues.set(json, queueId);
    return { ...location, origin: { ...entry, queueId } };
  };
  return {
    historyJson: JSON.stringify(history.map(encode)),
    pinnedHomeJson: pinnedHome ? JSON.stringify(encode(pinnedHome)) : '',
    queues
  };
}

/** Cache data-only JSON per tab; dirty browsing records are grouped in one pass.
 * The caller marks mutations and clears dirty IDs only after a successful write.
 * Favorite queues are stored once per snapshot, outside the location histories.
 */
export function createSessionSerializer() {
  const cache = new Map();
  const queueJson = new WeakMap();
  let previousQueues = new Map();
  let nextQueueId = 0;
  return (tabs, activeIndex, queries, memories, dirtyTabs, preferences = new Map()) => {
    const open = new Set(tabs.map(tab => tab.id));
    for (const id of cache.keys()) if (!open.has(id)) cache.delete(id);
    const changed = new Map();
    for (const tab of tabs) {
      if (!cache.has(tab.id) || dirtyTabs.has(tab.id)) {
        changed.set(tab.id, { version: 1, queries: [], memories: [] });
      }
    }
    if (changed.size) {
      for (const [key, query] of Object.entries(queries)) {
        try {
          const [id, identity] = JSON.parse(key);
          if (changed.has(id) && identity && typeof identity.kind === 'string' && typeof query === 'string') {
            changed.get(id).queries.push([identity, query]);
          }
        } catch (_) { /* Ignore malformed records, as loadBrowsing does. */ }
      }
      for (const [key, memory] of memories) {
        try {
          const [pageKey, query] = JSON.parse(key);
          const [id, identity] = JSON.parse(pageKey);
          if (changed.has(id) && identity && typeof identity.kind === 'string' && typeof query === 'string') {
            const clean = cleanMemory(memory, identity);
            if (Object.keys(clean).length) changed.get(id).memories.push([identity, query, clean]);
          }
        } catch (_) { /* One malformed key must not prevent saving other pages. */ }
      }
      for (const [key, value] of preferences) {
        const [id, identity] = JSON.parse(key);
        const browsing = changed.get(id);
        const clean = cleanPreferences(value, identity);
        if (browsing && Object.keys(clean).length) {
          (browsing.preferences ??= []).push([identity, clean]);
        }
      }
      for (const browsing of changed.values()) {
        browsing.memories = browsing.memories.slice(-MAX_SCROLL_MEMORIES);
      }
    }
    const favoriteQueues = new Map();
    const referenceQueue = queue => {
      let json = queueJson.get(queue);
      if (json === undefined) {
        json = JSON.stringify(queue);
        queueJson.set(queue, json);
      }
      const id = favoriteQueues.get(json) ?? previousQueues.get(json) ?? nextQueueId++;
      favoriteQueues.set(json, id);
      return [json, id];
    };
    const entries = tabs.map(tab => {
      const previous = cache.get(tab.id);
      const pinnedHome = tab.pinned ? tab.pinnedHome : null;
      const locations = previous?.history === tab.history && previous.pinnedHome === pinnedHome
        ? previous : encodeLocations(tab.history, pinnedHome, referenceQueue);
      const { historyJson, pinnedHomeJson, queues } = locations;
      for (const [queue, id] of queues) favoriteQueues.set(queue, id);
      const browsingJson = changed.has(tab.id) ? JSON.stringify(changed.get(tab.id)) : previous.browsingJson;
      const pinJson = pinnedHomeJson ? `,"pinned":true,"pinnedHome":${pinnedHomeJson}` : '';
      const json = previous && historyJson === previous.historyJson && pinnedHomeJson === previous.pinnedHomeJson
        && browsingJson === previous.browsingJson && tab.historyIndex === previous.historyIndex
        ? previous.json
        : `{"history":${historyJson},"historyIndex":${JSON.stringify(tab.historyIndex)},"browsing":${browsingJson}${pinJson}}`;
      cache.set(tab.id, { history: tab.history, historyJson, pinnedHome, pinnedHomeJson, queues, historyIndex: tab.historyIndex, browsingJson, json });
      return json;
    });
    previousQueues = favoriteQueues;
    const table = favoriteQueues.size
      ? `,"favoriteQueues":{${[...favoriteQueues].map(([queue, id]) => `"${id}":${queue}`).join(',')}}`
      : '';
    return `{"tabs":[${entries.join(',')}],"activeIndex":${JSON.stringify(activeIndex)}${table}}`;
  };
}

// When several old sibling hints resolve to one page, prefer the record the
// active history entry would have opened. Otherwise use the last saved value.
function* activeRecordLast(entries, activeIdentity) {
  const active = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!Array.isArray(entry)) continue;
    if (activeIdentity && JSON.stringify(entry[0]) === activeIdentity) active.push(entry);
    else yield entry;
  }
  yield* active;
}

export function loadBrowsing(saved, tabId, queries, memories, activeLocation, preferences = null) {
  if (saved?.version !== 1) return;
  const activeIdentity = activeLocation ? JSON.stringify(activeLocation) : null;
  for (const [identity, query] of activeRecordLast(saved.queries, activeIdentity)) {
    if (!identity || typeof identity.kind !== 'string' || identity.kind === 'cos-home' || typeof query !== 'string') continue;
    queries[JSON.stringify([tabId, pageIdentity(identity)])] = query;
  }
  const legacyPreferences = new Map();
  for (const [identity, query, value] of activeRecordLast(saved.memories, activeIdentity)) {
    if (!identity || typeof identity.kind !== 'string' || identity.kind === 'cos-home' || typeof query !== 'string') continue;
    const page = pageIdentity(identity);
    const pageKey = JSON.stringify([tabId, page]);
    const key = JSON.stringify([pageKey, query]);
    // Legacy keys can hold complementary grid/list positions for the same query.
    const previous = memories.get(key);
    const clean = cleanMemory(value, page);
    if (preferences) {
      const legacy = legacyPreferences.get(pageKey) || {};
      for (const field of page.kind === 'cos-cosers' ? ['cosSort', 'likedOnly'] : ['cosSort']) {
        if (clean[field] !== undefined && (legacy[field] === undefined || query === (queries[pageKey] || ''))) {
          legacy[field] = clean[field];
          legacyPreferences.set(pageKey, legacy);
        }
        delete clean[field];
      }
    }
    if (Object.keys(clean).length) memories.set(key, { ...previous, ...clean, tabId });
  }
  if (preferences) {
    for (const [key, value] of legacyPreferences) preferences.set(key, value);
    for (const [identity, value] of activeRecordLast(saved.preferences, activeIdentity)) {
      if (typeof identity?.kind !== 'string' || identity.kind === 'cos-home') continue;
      const page = pageIdentity(identity);
      const key = JSON.stringify([tabId, page]);
      preferences.set(key, { ...preferences.get(key), ...cleanPreferences(value, page) });
    }
    limitScrollMemories(memories, tabId);
  }
}

export function limitScrollMemories(memories, tabId) {
  const keys = [...memories].filter(([, value]) => value.tabId === tabId).map(([key]) => key);
  for (const key of keys.slice(0, Math.max(0, keys.length - MAX_SCROLL_MEMORIES))) memories.delete(key);
}

/** The old manual group was a bare array of history entries. */
export function decodeTabSnapshot(raw, createId) {
  const parsed = JSON.parse(raw);
  const entries = Array.isArray(parsed) ? parsed : parsed?.tabs;
  if (!Array.isArray(entries)) return null;
  const pageQueries = {};
  const scrollMemories = new Map();
  const preferences = new Map();
  const tabs = [];
  let activeTabId;
  const activeIndex = Math.max(0, Math.min(Math.trunc(Number(parsed.activeIndex) || 0), entries.length - 1));
  entries.forEach((entry, index) => {
    if (!Array.isArray(entry?.history) || !entry.history.length
      || !entry.history.every(item => item && typeof item.kind === 'string')) return;
    const id = createId();
    const historyIndex = Math.max(0, Math.min(Math.trunc(Number(entry.historyIndex) || 0), entry.history.length - 1));
    loadBrowsing(entry.browsing, id, pageQueries, scrollMemories, entry.history[historyIndex], preferences);
    const decodeLocation = savedLocation => {
      let location = savedLocation;
      if (location.origin?.viewKind === 'favorites' && Number.isSafeInteger(location.origin.queueId)) {
        const { queueId, ...origin } = location.origin;
        const queue = parsed.favoriteQueues?.[queueId];
        if (Array.isArray(queue)) origin.queue = queue;
        location = { ...location, origin };
      }
      if (location.kind === 'cos-home') return { kind: 'cos-sets', viewKind: 'all' };
      if (location.kind === 'cos-set' && location.origin?.viewKind === 'recent') {
        return {
          ...location,
          origin: { viewKind: 'all', list: { kind: 'cos-sets', viewKind: 'all', recentOnly: true } },
          options: RECENT_COS_OPTIONS
        };
      }
      if (location.kind === 'folder') {
        const { siblings, ...position } = location;
        return position;
      }
      if (location.kind === 'cos-sets') {
        const { returnSetId, returnToken, ...position } = location;
        return position;
      }
      if (location.kind === 'cos-set' && location.options?.sortBy === 'sourceOrder') {
        const { sequenceId, orderRevision, ...options } = location.options;
        const sortBy = isCosPersonPage('cosers', options.coserId) ? 'intakeAt' : 'name';
        return { ...location, options: { ...options, sortBy, sortDirection: defaultSortDirection(sortBy) } };
      }
      return location;
    };
    const history = entry.history.map(decodeLocation);
    // Only collapse equivalent neighbours created by the homepage migration.
    // Keep the cursor (and any newer per-list visit references) in the new coordinates.
    const indexMap = [];
    const migrated = [];
    const isPlainAll = location => location?.kind === 'cos-sets'
      && (location.viewKind || 'all') === 'all' && !location.entity && !location.recentOnly
      && Object.keys(location).every(key => ['kind', 'viewKind', 'entity'].includes(key));
    history.forEach((location, i) => {
      const touchesHome = entry.history[i]?.kind === 'cos-home' || entry.history[i - 1]?.kind === 'cos-home';
      if (!(touchesHome && isPlainAll(location) && isPlainAll(migrated.at(-1)))) migrated.push(location);
      indexMap.push(migrated.length - 1);
    });
    const remapVisit = location => {
      const visit = location.origin?.visit;
      const index = visit && !visit.external ? indexMap[visit.index] : undefined;
      if (index === undefined || index === visit.index) return location;
      return { ...location, origin: { ...location.origin, visit: { ...visit, index } } };
    };
    const tab = { id, history: migrated.map(remapVisit), historyIndex: indexMap[historyIndex] };
    if (entry.pinned === true && typeof entry.pinnedHome?.kind === 'string') {
      tab.pinned = true;
      tab.pinnedHome = remapVisit(decodeLocation(entry.pinnedHome));
    }
    tabs.push(tab);
    if (index <= activeIndex || !activeTabId) activeTabId = id;
  });
  if (!tabs.length) return null;
  const ordered = [...tabs.filter(tab => tab.pinned), ...tabs.filter(tab => !tab.pinned)];
  return { tabs: ordered, activeTabId, pageQueries, scrollMemories, preferences };
}
