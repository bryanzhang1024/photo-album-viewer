export function pageIdentity(location) {
  const { kind } = location;
  if (kind === 'folder') {
    return { kind, sourceId: location.sourceId, relativePath: location.relativePath || '' };
  }
  if (kind === 'cos-sets') {
    return { kind, viewKind: location.viewKind || 'all', entityId: location.entity?.id || null };
  }
  return location;
}

function browsingIdentity(identity) {
  return identity.kind === 'folder' ? pageIdentity(identity) : identity;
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

function cleanMemory(value, includeVariants = true) {
  const clean = {};
  if (!value || typeof value !== 'object') return clean;
  for (const slot of ['grid', 'list']) {
    const saved = snapshot(value[slot]);
    if (saved) clean[slot] = saved;
  }
  if (['sourceOrder', 'name', 'imageCount', 'lastModified'].includes(value.cosSort?.field)
    && ['asc', 'desc'].includes(value.cosSort?.direction)) clean.cosSort = { field: value.cosSort.field, direction: value.cosSort.direction };
  if (typeof value.cosSource === 'string') clean.cosSource = value.cosSource;
  if (typeof value.likedOnly === 'boolean') clean.likedOnly = value.likedOnly;
  if (includeVariants && value.variants && typeof value.variants === 'object') {
    clean.variants = Object.fromEntries(Object.entries(value.variants).map(([key, memory]) => [key, cleanMemory(memory, false)]));
  }
  return clean;
}

/** Cache data-only JSON per tab; dirty browsing records are grouped in one pass.
 * The caller marks mutations and clears dirty IDs only after a successful write.
 * Session format stays pav.tabs.v1, so older installations can still read it.
 */
export function createSessionSerializer() {
  const cache = new Map();
  return (tabs, activeIndex, queries, memories, dirtyTabs) => {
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
            changed.get(id).memories.push([identity, query, cleanMemory(memory)]);
          }
        } catch (_) { /* One malformed key must not prevent saving other pages. */ }
      }
    }
    const entries = tabs.map(tab => {
      const previous = cache.get(tab.id);
      const historyJson = previous?.history === tab.history ? previous.historyJson : JSON.stringify(tab.history);
      const browsingJson = changed.has(tab.id) ? JSON.stringify(changed.get(tab.id)) : previous.browsingJson;
      const json = previous && historyJson === previous.historyJson && browsingJson === previous.browsingJson && tab.historyIndex === previous.historyIndex
        ? previous.json
        : `{"history":${historyJson},"historyIndex":${JSON.stringify(tab.historyIndex)},"browsing":${browsingJson}}`;
      cache.set(tab.id, { history: tab.history, historyJson, historyIndex: tab.historyIndex, browsingJson, json });
      return json;
    });
    return `{"tabs":[${entries.join(',')}],"activeIndex":${JSON.stringify(activeIndex)}}`;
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

export function loadBrowsing(saved, tabId, queries, memories, activeLocation) {
  if (saved?.version !== 1) return;
  const activeIdentity = activeLocation?.kind === 'folder' ? JSON.stringify(activeLocation) : null;
  for (const [identity, query] of activeRecordLast(saved.queries, activeIdentity)) {
    if (!identity || typeof identity.kind !== 'string' || typeof query !== 'string') continue;
    queries[JSON.stringify([tabId, browsingIdentity(identity)])] = query;
  }
  for (const [identity, query, value] of activeRecordLast(saved.memories, activeIdentity)) {
    if (!identity || typeof identity.kind !== 'string' || typeof query !== 'string') continue;
    const pageKey = JSON.stringify([tabId, browsingIdentity(identity)]);
    const key = JSON.stringify([pageKey, query]);
    // Legacy keys can hold complementary grid/list positions for the same query.
    const previous = identity.kind === 'folder' ? memories.get(key) : null;
    memories.set(key, { ...previous, ...cleanMemory(value), tabId });
  }
}
