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

function pageIdentity(key, tabId) {
  try {
    const [id, identity] = JSON.parse(key);
    return id === tabId && identity && typeof identity.kind === 'string' ? identity : null;
  } catch (_) { return null; }
}

export function saveBrowsing(tabId, queries, memories) {
  const savedQueries = [];
  for (const [key, query] of Object.entries(queries)) {
    const identity = pageIdentity(key, tabId);
    if (identity && typeof query === 'string') savedQueries.push([identity, query]);
  }
  const savedMemories = [];
  for (const [key, memory] of memories) {
    try {
      const [pageKey, query] = JSON.parse(key);
      const identity = pageIdentity(pageKey, tabId);
      if (identity && typeof query === 'string') savedMemories.push([identity, query, cleanMemory(memory)]);
    } catch (_) { /* A malformed key must not prevent saving other pages. */ }
  }
  return { version: 1, queries: savedQueries, memories: savedMemories };
}

export function loadBrowsing(saved, tabId, queries, memories) {
  if (saved?.version !== 1) return;
  for (const entry of Array.isArray(saved.queries) ? saved.queries : []) {
    if (!Array.isArray(entry)) continue;
    const [identity, query] = entry;
    if (identity && typeof identity.kind === 'string' && typeof query === 'string') queries[JSON.stringify([tabId, identity])] = query;
  }
  for (const entry of Array.isArray(saved.memories) ? saved.memories : []) {
    if (!Array.isArray(entry)) continue;
    const [identity, query, value] = entry;
    if (!identity || typeof identity.kind !== 'string' || typeof query !== 'string') continue;
    const pageKey = JSON.stringify([tabId, identity]);
    memories.set(JSON.stringify([pageKey, query]), { ...cleanMemory(value), tabId });
  }
}
