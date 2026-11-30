const crypto = require('crypto');
const fs = require('fs').promises;
const path = require('path');
const { isDeepStrictEqual } = require('util');
const {
  attachFavoriteLocator,
  collectAlbumPreviewPaths,
  getFavoriteCosSetId,
  materializeAlbumPreviewPaths,
  materializeFavoritePath
} = require('../../common/favorite-locator');
const { getPortableRelativePath, isPortableRelativePath } = require('../../common/path-codec');
const {
  describeFavoriteLocation,
  fingerprintContainedFile,
  fingerprintFile,
  inspectFavorite,
  probeFavoritePath,
  readFavoriteCosSetId,
  sameObject
} = require('./FavoriteIdentity');
const { IMAGE_EXTENSIONS } = require('./FolderCoverService');
const { normalizeDirectoryIdentity } = require('./FavoritesReconciliation');

const COLLECTIONS = ['folders', 'albums', 'images'];
const PREVIEW_FIELDS = ['previewRelativePaths', 'previewImages', 'previewSamples', 'samples', 'previewImagePath'];
const LOCATION_FIELDS = ['path', 'sourceId', 'relativePath', 'albumPath', ...PREVIEW_FIELDS];
const LIMITS = { paths: 15000, depth: 12, hashes: 3000, candidates: 50, cachedPlans: 8, cachedBatches: 12 };
const MISSING_CODES = new Set(['ENOENT', 'ENOTDIR']);

function itemType(collection) {
  return collection === 'images' ? 'file' : 'directory';
}

function itemKey(collection, id) {
  return JSON.stringify([collection, id]);
}

function entries(data) {
  return COLLECTIONS.flatMap((collection) => (data[collection] || [])
    .filter((item) => item && typeof item.id === 'string')
    .map((item) => ({ collection, item, key: itemKey(collection, item.id) })));
}

function indexEntries(favorites) {
  const unique = new Map();
  const duplicate = new Set();
  for (const entry of favorites) {
    if (unique.has(entry.key)) duplicate.add(entry.key);
    unique.set(entry.key, entry);
  }
  for (const key of duplicate) unique.delete(key);
  return unique;
}

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function absolute(value) {
  return typeof value === 'string' && path.isAbsolute(value);
}

function isImage(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  return IMAGE_EXTENSIONS.has(extension) || extension === '.jfif';
}

function isScanRoot(root) {
  return absolute(root) && path.resolve(root) !== path.parse(root).root && path.resolve(root) !== '/Volumes';
}

function namedLike(collection, left, right) {
  if (!absolute(left)) return false;
  const normalize = collection === 'images' ? (name) => name.normalize('NFC') : normalizeDirectoryIdentity;
  return normalize(path.basename(left)) === normalize(path.basename(right));
}

function makeFailure(error) {
  return { success: false, error };
}

function cacheLimited(cache, key, value, limit) {
  cache.set(key, value);
  if (cache.size > limit) cache.delete(cache.keys().next().value);
}

async function recordAt(target, type, permittedRoot) {
  if (!absolute(target)) return null;
  try {
    const entry = await fs.lstat(target);
    if (entry.isSymbolicLink()) return null;
    const realPath = await fs.realpath(target);
    if (permittedRoot && !inside(permittedRoot, realPath)) return null;
    const result = await probeFavoritePath(target, type);
    if (result.status !== 'available') return null;
    return { path: target, realPath, stats: result.stats, type };
  } catch {
    return null;
  }
}

function objectKey(record) {
  const { dev, ino } = record.stats;
  return Number.isFinite(dev) && Number.isFinite(ino) && ino > 0
    ? JSON.stringify([record.type, dev, ino])
    : JSON.stringify([record.type, record.realPath]);
}

function pathKey(type, target) {
  return JSON.stringify([type, path.resolve(target)]);
}

async function scan(scopePaths) {
  const records = new Map();
  const completeRoots = [];
  const scanned = new Set();
  let limited = false;
  let visited = 0;

  for (const scope of scopePaths) {
    if (!isScanRoot(scope)) continue;
    let realScope;
    try {
      realScope = await fs.realpath(scope);
    } catch (error) {
      if (!MISSING_CODES.has(error.code)) limited = true;
      continue;
    }
    if (!isScanRoot(realScope) || completeRoots.some((root) => inside(root, realScope))) continue;
    const pending = [{ directory: scope, depth: 0 }];
    let complete = true;
    while (pending.length) {
      if (visited >= LIMITS.paths) { complete = false; break; }
      const { directory, depth } = pending.pop();
      const directoryRecord = await recordAt(directory, 'directory', realScope);
      if (!directoryRecord) { complete = false; continue; }
      if (scanned.has(directoryRecord.realPath)) { complete = false; continue; }
      scanned.add(directoryRecord.realPath);
      records.set(directoryRecord.realPath, directoryRecord);
      let children;
      try {
        children = await fs.readdir(directory, { withFileTypes: true });
      } catch {
        complete = false;
        continue;
      }

      for (const child of children.sort((left, right) => left.name.localeCompare(right.name, 'en'))) {
        if (visited >= LIMITS.paths) { complete = false; break; }
        visited += 1;
        const childPath = path.join(directory, child.name);
        if (child.isDirectory()) {
          if (depth < LIMITS.depth) pending.push({ directory: childPath, depth: depth + 1 });
          else complete = false;
        } else if (child.isFile() && isImage(childPath)) {
          const file = await recordAt(childPath, 'file', realScope);
          if (file) records.set(file.realPath, file);
          else complete = false;
        }
      }
    }
    if (complete) completeRoots.push(realScope);
    else limited = true;
  }
  return { records: [...records.values()], completeRoots, limited };
}

function createEvidence() {
  const hashes = new Map();
  const cosIds = new Map();
  let limited = false;

  async function fingerprint(directory, relativePath, knownSize, expectedStats) {
    const target = relativePath ? path.join(directory, relativePath) : directory;
    if (!hashes.has(target)) {
      if (hashes.size >= LIMITS.hashes) { limited = true; return null; }
      hashes.set(target, relativePath
        ? fingerprintContainedFile(directory, relativePath) : fingerprintFile(directory, expectedStats));
    }
    const result = await hashes.get(target);
    if (!result || (knownSize !== undefined && result.size !== knownSize)) limited = true;
    return result;
  }

  function cosId(directory) {
    if (!cosIds.has(directory)) cosIds.set(directory, readFavoriteCosSetId(directory));
    return cosIds.get(directory);
  }

  return { fingerprint, cosId, isLimited: () => limited };
}

async function albumSampleHits(record, samples, evidence) {
  let hits = 0;
  for (const sample of samples) {
    const relativePath = sample?.relativePath;
    if (!relativePath || !isPortableRelativePath(relativePath)) continue;
    const target = path.join(record.path, relativePath);
    try {
      const stats = await fs.lstat(target);
      if (!stats.isFile() || stats.size !== sample.size) continue;
    } catch {
      continue;
    }
    const result = await evidence.fingerprint(record.path, relativePath, sample.size);
    if (result?.sha256 === sample.sha256) hits += 1;
  }
  return hits;
}

async function folderSampleHits(record, samples) {
  let hits = 0;
  for (const sample of samples) {
    const { name, type, size } = sample || {};
    if (!name || !isPortableRelativePath(name) || name.includes('/')
      || (type !== 'file' && type !== 'directory')) continue;
    try {
      const stats = await fs.lstat(path.join(record.path, name));
      if (type === 'directory' ? stats.isDirectory() : stats.isFile() && stats.size === size) hits += 1;
    } catch {
      // An unobserved child is not evidence.
    }
  }
  return hits;
}

function favoriteCosId(item) {
  return getFavoriteCosSetId(item) || getFavoriteCosSetId(item.identity);
}

async function matchRecord(entry, location, record, context) {
  const { collection, item } = entry;
  const { evidence, explicit, verifiedAlbumPaths, completeRoots } = context;
  const identity = item.identity?.schemaVersion === 1 ? item.identity : null;
  const objectMatch = sameObject(identity, record.stats, record.type)
    || sameObject(identity?.location, record.stats, record.type);
  const nameMatch = namedLike(collection, location, record.path);
  const hint = explicit ? '手动选择的位置，请确认' : '名称或目录线索相符，请确认';

  if (collection === 'images') {
    const size = identity?.size ?? (Number.isFinite(item.size) && item.size > 0 ? item.size : undefined);
    if (size !== undefined && size !== record.stats.size) return null;
    if (!identity?.sha256) {
      return explicit || nameMatch ? { match: 'hint', reason: hint } : null;
    }
    const result = await evidence.fingerprint(record.path, null, size, record.stats);
    if (result?.sha256 !== identity.sha256) return null;
    if (objectMatch) return { match: 'object', reason: '同盘移动' };
    const complete = completeRoots.some((root) => inside(root, record.realPath));
    const inVerifiedAlbum = verifiedAlbumPaths.some((album) => inside(album, record.realPath));
    return { match: (explicit || (complete && (context.manual || inVerifiedAlbum))) ? 'hash' : 'hashOutside',
      reason: '内容指纹完全一致' };
  }

  const cosSetId = favoriteCosId(item);
  if (cosSetId) {
    const foundCosId = await evidence.cosId(record.path);
    if (foundCosId && foundCosId !== cosSetId) return null;
    if (foundCosId === cosSetId) return { match: 'cos', reason: 'Cos 套图标识一致' };
  }

  if (objectMatch) return { match: 'object', reason: '同盘移动' };
  const samples = collection === 'albums' && Array.isArray(identity?.samples) ? identity.samples.slice(0, 6) : [];
  const hits = await albumSampleHits(record, samples, evidence);
  if (hits >= 2 && hits === samples.length && !cosSetId) {
    return { match: 'samples', reason: '相簿样本全部一致' };
  }
  if (hits > 0) return { match: 'partial', reason: '相簿样本命中 ' + hits + '/' + samples.length + '，请确认' };
  const children = collection === 'folders' && Array.isArray(identity?.children) ? identity.children.slice(0, 6) : [];
  const childHits = await folderSampleHits(record, children);
  if (childHits > 0) return { match: 'children', reason: '直接子项有 ' + childHits + ' 条线索一致，请确认' };
  if (explicit || nameMatch) return { match: 'hint', reason: hint };
  return null;
}

function chooseConfidence(matches, limited) {
  const identityMatches = matches.filter(({ match }) => match === 'object' || match === 'cos');
  const cosMatches = identityMatches.filter(({ match }) => match === 'cos');
  const fingerprints = matches.filter(({ match }) => ['object', 'hash', 'hashOutside'].includes(match));
  const directoryMatches = matches.filter(({ match }) => match === 'samples' || match === 'partial');
  const duplicateHash = fingerprints.length > 1 && fingerprints[0].type === 'file';
  if (cosMatches.length > 1 || duplicateHash) {
    const duplicateMatches = duplicateHash ? fingerprints : cosMatches;
    const reason = duplicateHash ? '内容一致，但存在多个副本，请确认' : '同一 Cos 套图存在多个位置，请确认';
    return duplicateMatches.map((candidate) => ({ ...candidate, verified: false, reason }));
  }

  const strong = identityMatches.length ? identityMatches : matches.filter(({ match }) => match === 'hash'
    || (match === 'samples' && directoryMatches.length === 1));
  if (strong.length === 1 && (!limited || strong[0].match === 'object')) {
    return [{ ...strong[0], verified: true }];
  }
  return matches.map((candidate) => ({
    ...candidate,
    verified: false,
    reason: candidate.match === 'hashOutside'
      ? '内容一致，但不在已验证的相簿中，请确认'
      : (limited && strong.includes(candidate) ? candidate.reason + '，搜索未覆盖全部位置，请确认' : candidate.reason)
  }));
}

async function realDirectory(target) {
  if (!absolute(target)) return null;
  try {
    const result = await probeFavoritePath(target, 'directory');
    return result.status === 'available' ? await fs.realpath(target) : null;
  } catch {
    return null;
  }
}

async function albumPathsFor(entry, albumPaths, repairedAlbums, directoryObjects) {
  const { item } = entry;
  const location = item.identity?.albumLocation;
  const oldPaths = [location?.path, item.albumPath].filter(absolute);
  const verified = [];
  if (location) {
    const found = directoryObjects.get(objectKey({ type: 'directory', stats: location, realPath: location.path }));
    if (found && sameObject(location, found.stats, 'directory')) verified.push(found.realPath);
  }
  for (const albumPath of oldPaths) {
    if (albumPaths.has(albumPath)) verified.push(albumPaths.get(albumPath));
    if (repairedAlbums.has(albumPath)) verified.push(repairedAlbums.get(albumPath));
    if (location) {
      const current = await probeFavoritePath(albumPath, 'directory');
      if (current.status === 'available' && sameObject(location, current.stats, 'directory')) {
        verified.push(await realDirectory(albumPath));
      }
    }
  }
  return verified.filter(Boolean);
}

async function makeMatches(entry, records, context) {
  const matches = [];
  for (const record of records) {
    if (record.type !== itemType(entry.collection)) continue;
    const evidence = await matchRecord(entry, entry.oldPath, record, context);
    if (evidence) matches.push({ ...record, ...evidence });
  }
  return matches;
}

function collectionRows(entry, matches, limited) {
  const candidates = chooseConfidence(matches, limited)
    .sort((left, right) => left.path.localeCompare(right.path, 'en'))
    .slice(0, LIMITS.candidates)
    .map((candidate) => ({ ...candidate, id: crypto.randomUUID() }));
  return {
    collection: entry.collection,
    id: entry.item.id,
    oldPath: entry.oldPath,
    status: candidates.some(({ verified }) => verified) ? 'verified' : (candidates.length ? 'review' : 'unresolved'),
    candidates
  };
}

function removeConflictingDefaults(rows) {
  const defaults = new Map();
  for (const row of rows) {
    const candidate = row.candidates.find(({ verified }) => verified);
    if (!candidate) continue;
    const key = objectKey(candidate);
    const others = defaults.get(key) || [];
    others.push({ row, candidate });
    defaults.set(key, others);
  }
  for (const matching of defaults.values()) {
    if (matching.length < 2) continue;
    for (const { row, candidate } of matching) {
      row.status = 'review';
      candidate.verified = false;
      candidate.reason += '，多条收藏指向同一位置，请确认';
    }
  }
}

function publicPlan(plan) {
  return {
    planId: plan.planId,
    version: plan.version,
    scanLimited: plan.scanLimited,
    items: plan.items.map((row) => ({
      ...row,
      candidates: row.candidates.map(({ id, path: candidatePath, verified, reason }) => ({
        id, path: candidatePath, verified, reason
      }))
    }))
  };
}

function bindingProjection(item, includeIdentity = true) {
  const fields = Object.fromEntries(LOCATION_FIELDS
    .filter((field) => Object.hasOwn(item, field))
    .map((field) => [field, item[field]]));
  if (!includeIdentity || item.identity?.schemaVersion !== 1) return { fields };
  const { location, albumLocation, albumRelativePath } = item.identity;
  return { fields, identity: { location, albumLocation, albumRelativePath } };
}

function applyBinding(item, binding) {
  const next = { ...item };
  for (const field of LOCATION_FIELDS) delete next[field];
  Object.assign(next, binding.fields);
  if (next.identity?.schemaVersion === 1 && binding.identity) {
    next.identity = { ...next.identity };
    for (const [key, value] of Object.entries(binding.identity)) {
      if (value === undefined) delete next.identity[key];
      else next.identity[key] = value;
    }
  }
  return next;
}

function objectLocation(target, roots) {
  const { dev, ino, birthtimeMs } = target.stats;
  return {
    ...describeFavoriteLocation(target.path, roots),
    type: target.type, dev, ino, birthtimeMs
  };
}

async function findPreviewPaths(item, oldPath, newPath) {
  const legacy = collectAlbumPreviewPaths(item).flatMap((target) => [oldPath, item.path]
    .map((base) => getPortableRelativePath(base, target)));
  const storedPreviews = Array.isArray(item.previewRelativePaths) ? item.previewRelativePaths : [];
  const relativePaths = new Set([...storedPreviews, ...legacy]);
  const root = await realDirectory(newPath);
  const available = [];
  for (const relative of relativePaths) {
    if (!relative || !isPortableRelativePath(relative)) continue;
    const valid = await recordAt(path.join(newPath, relative), 'file', root);
    if (valid) available.push(relative);
  }
  if (available.length || !root) return available;
  try {
    const children = await fs.readdir(newPath, { withFileTypes: true });
    const first = children.filter((child) => child.isFile() && isImage(child.name))
      .sort((left, right) => left.name.localeCompare(right.name, 'en'))[0];
    return first ? [first.name] : [];
  } catch {
    return [];
  }
}

async function relocate(entry, oldPath, target, roots) {
  const { item, collection } = entry;
  const sourceRoots = roots.filter((source) => typeof source.sourceId === 'string');
  const located = attachFavoriteLocator({ path: target.path }, sourceRoots);
  const next = { ...item };
  delete next.sourceId;
  delete next.relativePath;
  Object.assign(next, located);
  if (next.identity?.schemaVersion === 1) {
    next.identity = { ...next.identity, location: objectLocation(target, roots) };
  }
  if (collection === 'images') {
    const relative = item.identity?.albumRelativePath;
    const targetParts = target.path.split(path.sep);
    const albumPath = relative && isPortableRelativePath(relative)
      && targetParts.slice(-relative.split('/').length).join('/') === relative
      ? targetParts.slice(0, -relative.split('/').length).join(path.sep) || path.parse(target.path).root
      : path.dirname(target.path);
    next.albumPath = albumPath;
    if (next.identity?.schemaVersion === 1) {
      const album = await recordAt(albumPath, 'directory');
      next.identity.albumLocation = album
        ? objectLocation(album, roots) : describeFavoriteLocation(albumPath, roots);
      next.identity.albumRelativePath = getPortableRelativePath(albumPath, target.path);
    }
    return bindingProjection(next);
  }
  const previewRelativePaths = await findPreviewPaths(item, oldPath, target.path);
  for (const key of PREVIEW_FIELDS) delete next[key];
  if (!previewRelativePaths.length) return bindingProjection(next);
  return bindingProjection(materializeAlbumPreviewPaths({
    ...next,
    previewImages: item.previewImages,
    previewRelativePaths
  }));
}

async function occupiedTargets(data, roots, excluded) {
  const claimed = new Set();
  for (const entry of entries(data)) {
    if (excluded.has(entry.key)) continue;
    const type = itemType(entry.collection);
    const paths = new Set([entry.item.path, materializeFavoritePath(entry.item, roots)?.path]);
    for (const target of paths) {
      if (!absolute(target)) continue;
      claimed.add(pathKey(type, target));
      const result = await probeFavoritePath(target, type);
      if (result.status === 'available') {
        claimed.add(objectKey({ type, stats: result.stats, realPath: target }));
      }
    }
  }
  return claimed;
}

function updateItems(data, updates) {
  const next = { ...data };
  for (const collection of COLLECTIONS) {
    if (!Array.isArray(data[collection])) continue;
    next[collection] = data[collection].map((item) => {
      const binding = updates.get(itemKey(collection, item?.id));
      return binding ? applyBinding(item, binding) : item;
    });
  }
  return next;
}

function matchesSavedRecord(before, current) {
  return before.addedAt === current.addedAt
    && isDeepStrictEqual(bindingProjection(before), bindingProjection(current))
    && isDeepStrictEqual(before.identity, current.identity)
    && before.cosSetId === current.cosSetId && before.size === current.size;
}

function stableTarget(before, after) {
  return after?.realPath === before.realPath && objectKey(before) === objectKey(after)
    && before.stats.birthtimeMs === after.stats.birthtimeMs
    && before.stats.mtimeMs === after.stats.mtimeMs && before.stats.ctimeMs === after.stats.ctimeMs
    && before.stats.size === after.stats.size;
}

function createFavoriteRepair({ loadFavorites, listSourceRoots, transact, listCosAlbums = async () => [] }) {
  const plans = new Map();
  const batches = new Map();

  async function generatePlan({ collection, id, scopePath, targetPath } = {}) {
    if ((scopePath && targetPath) || (targetPath && (!COLLECTIONS.includes(collection) || typeof id !== 'string'))) {
      throw new Error('请选择一个新文件夹或单条收藏的位置');
    }
    const favorites = await loadFavorites();
    const roots = await listSourceRoots();
    const favoritesEntries = entries(favorites);
    const unique = indexEntries(favoritesEntries);
    const missing = [];
    const ambiguous = new Map();
    const albumPaths = new Map();
    const searchRoots = new Set();
    for (const entry of favoritesEntries) {
      const { item } = entry;
      const requested = (!collection || entry.collection === collection) && (!id || item.id === id);
      if (!requested && (entry.collection !== 'albums' || scopePath || targetPath)) continue;
      const inspection = await inspectFavorite(entry.collection, item, roots);
      if (entry.collection === 'albums' && inspection.status === 'available') {
        const verifiedPath = await realDirectory(inspection.path);
        if (verifiedPath && item.identity?.schemaVersion === 1) {
          albumPaths.set(item.path, verifiedPath);
          albumPaths.set(inspection.path, verifiedPath);
        }
      }
      if (!requested || inspection.status !== 'missing') continue;
      const oldPath = inspection.path || item.path;
      if (!unique.has(entry.key)) {
        ambiguous.set(entry.key, {
          collection: entry.collection, id: item.id, oldPath,
          status: 'unresolved', candidates: [], reason: '收藏的旧编号重复，无法安全修改'
        });
        continue;
      }
      missing.push({ ...entry, oldPath });
      if (!scopePath && !targetPath) {
        for (const hint of [oldPath, item.path, item.identity?.location?.path]) {
          if (!absolute(hint)) continue;
          const root = describeFavoriteLocation(hint, roots).rootPath;
          if (isScanRoot(root)) {
            searchRoots.add(root);
          } else {
            searchRoots.add(path.dirname(hint));
            searchRoots.add(path.dirname(path.dirname(hint)));
          }
        }
      }
    }
    if (scopePath) {
      if (!isScanRoot(scopePath) || !await realDirectory(scopePath)) {
        throw new Error('所选文件夹暂不可读，请选择其他位置');
      }
      searchRoots.add(scopePath);
    }
    // Traverse containing roots first so overlapping paths don't reduce coverage.
    const orderedRoots = [...searchRoots]
      .filter(isScanRoot)
      .sort((left, right) => left.length - right.length || left.localeCompare(right, 'en'));
    const scanned = missing.length ? await scan(orderedRoots) : { records: [], completeRoots: [], limited: false };
    if (targetPath && missing.length) {
      const direct = await recordAt(targetPath, itemType(collection));
      if (direct) scanned.records.push(direct);
    }
    const evidence = createEvidence();
    const directoryObjects = new Map(scanned.records.filter(({ type }) => type === 'directory')
      .map((record) => [objectKey(record), record]));
    const repairedAlbums = new Map();
    const rows = [...ambiguous.values()];
    const stored = new Map();
    const searchScope = scopePath ? await realDirectory(scopePath) : null;
    let limited = scanned.limited;

    for (const entry of missing) {
      const { item } = entry;
      const verifiedAlbumPaths = entry.collection === 'images' && !scopePath && !targetPath
        ? await albumPathsFor(entry, albumPaths, repairedAlbums, directoryObjects) : [];
      const records = [...scanned.records];
      const cosId = favoriteCosId(item);
      let knownExternalCosLocation = false;
      if (entry.collection !== 'images' && cosId && !targetPath) {
        const knownPaths = await listCosAlbums(cosId);
        const existing = new Set(records.map((record) => record.realPath));
        for (const known of knownPaths || []) {
          if (!absolute(known)) continue;
          if (scopePath && (!searchScope || !inside(scopePath, known))) {
            if (known !== item.path && known !== entry.oldPath) knownExternalCosLocation = true;
            continue;
          }
          const record = await recordAt(known, 'directory', searchScope);
          if (record && !existing.has(record.realPath)) {
            records.push(record);
            existing.add(record.realPath);
          }
        }
      }
      const matches = await makeMatches(entry, records, {
        evidence, explicit: Boolean(targetPath), manual: Boolean(scopePath),
        verifiedAlbumPaths, completeRoots: scanned.completeRoots
      });
      limited = limited || evidence.isLimited();
      const row = collectionRows(entry, matches, limited);
      if (knownExternalCosLocation && row.candidates.some((candidate) => candidate.verified && candidate.match === 'cos')) {
        row.status = 'review';
        for (const candidate of row.candidates) {
          candidate.verified = false;
          candidate.reason = '索引中还有同一 Cos 套图的其他位置，请确认';
        }
      }
      if (entry.collection === 'albums' && row.status === 'verified') {
        repairedAlbums.set(item.path, row.candidates[0].realPath);
        repairedAlbums.set(entry.oldPath, row.candidates[0].realPath);
      }
      rows.push(row);
      stored.set(entry.key, entry.item);
    }
    removeConflictingDefaults(rows);
    return {
      planId: crypto.randomUUID(), version: favorites.version, items: rows, scanLimited: limited,
      stored, searchScope, request: { collection, id, scopePath, targetPath }
    };
  }

  async function plan(request) {
    const result = await generatePlan(request);
    cacheLimited(plans, result.planId, result, LIMITS.cachedPlans);
    return publicPlan(result);
  }

  async function commit({ planId, selections } = {}) {
    const proposal = plans.get(planId);
    if (!proposal) return makeFailure('修复方案已过期，请重新检查');
    if (!Array.isArray(selections) || !selections.length) return makeFailure('请先勾选要修复的收藏');
    const chosen = new Map();
    const rows = new Map(proposal.items.map((row) => [itemKey(row.collection, row.id), row]));
    for (const selection of selections) {
      const key = itemKey(selection?.collection, selection?.id);
      const row = rows.get(key);
      const candidate = row?.candidates.find(({ id }) => id === selection?.candidateId);
      if (!candidate || chosen.has(key)) return makeFailure('修复勾选无效，请重新检查');
      chosen.set(key, { candidate, row });
    }

    // Recheck claims that depended on a unique copy in the scanned scope.
    // Run this potentially slow search before entering the favorites queue.
    const uniqueChoices = [...chosen].filter(([, { candidate }]) => candidate.verified
      && ['hash', 'cos', 'samples'].includes(candidate.match));
    if (uniqueChoices.length && !proposal.request.targetPath) {
      let refreshed;
      try {
        refreshed = await generatePlan(proposal.request);
      } catch {
        return makeFailure('原搜索范围已变化，请重新检查');
      }
      if (refreshed.version === proposal.version) {
        const checkedRows = new Map(refreshed.items.map((row) => [itemKey(row.collection, row.id), row]));
        const unchanged = uniqueChoices.every(([key, { candidate }]) => checkedRows.get(key)?.candidates
          .some((fresh) => fresh.verified && fresh.realPath === candidate.realPath));
        if (!unchanged) return makeFailure('新位置已不再能唯一验证，请重新检查');
      }
    }

    const batchId = crypto.randomUUID();
    let inverse;
    const result = await transact(proposal.version, async (current, roots) => {
      const inventory = indexEntries(entries(current));
      const claimed = await occupiedTargets(current, roots, chosen);
      const updates = new Map();
      inverse = new Map();
      const evidence = createEvidence();
      if (proposal.request.scopePath && await realDirectory(proposal.request.scopePath) !== proposal.searchScope) {
        throw new Error('原搜索范围已变化，请重新检查');
      }
      for (const [key, { candidate, row }] of chosen) {
        const entry = inventory.get(key);
        const source = proposal.stored.get(key);
        if (!entry || !matchesSavedRecord(source, entry.item)) {
          throw new Error('收藏已变化，请重新检查');
        }
        const status = await inspectFavorite(entry.collection, entry.item, roots);
        if (status.status !== 'missing' || (status.path || entry.item.path) !== row.oldPath) {
          throw new Error('原位置状态已变化，请重新检查');
        }

        const target = await recordAt(candidate.path, candidate.type, proposal.searchScope);
        if (!stableTarget(candidate, target)) throw new Error('新位置已变化，请重新检查');
        const checked = await matchRecord(entry, row.oldPath, target, {
          evidence, explicit: true, manual: true, verifiedAlbumPaths: [], completeRoots: []
        });
        const expected = candidate.match === 'hashOutside' ? 'hash' : candidate.match;
        if (!checked || checked.match !== expected) throw new Error('新位置的内容或标识已变化，请重新检查');
        const targetKey = objectKey(target);
        const destination = pathKey(candidate.type, target.path);
        if (claimed.has(targetKey) || claimed.has(destination)) {
          throw new Error('同一个目标已有收藏，或被多条收藏选中，请分别选择新位置');
        }
        claimed.add(targetKey);
        claimed.add(destination);
        const after = await relocate(entry, row.oldPath, target, roots);
        updates.set(key, after);
        inverse.set(key, { before: bindingProjection(entry.item), after, addedAt: entry.item.addedAt });
      }
      return { data: updateItems(current, updates), appliedCount: updates.size, batchId };
    });
    if (result.success) {
      cacheLimited(batches, batchId, inverse, LIMITS.cachedBatches);
      plans.delete(planId);
    }
    return result;
  }

  async function undo({ batchId } = {}) {
    const batch = batches.get(batchId);
    if (!batch) return makeFailure('本次修复的撤销记录已失效');
    const result = await transact(undefined, async (current, roots) => {
      const inventory = indexEntries(entries(current));
      const updates = new Map();
      for (const [key, change] of batch) {
        const entry = inventory.get(key);
        if (entry && change.addedAt === entry.item.addedAt
          && isDeepStrictEqual(change.after, bindingProjection(entry.item, Boolean(change.after.identity)))) {
          updates.set(key, change.before);
        }
      }

      // If a later favorite now occupies a former location, leave that
      // repaired entry alone rather than recreate a duplicate.
      let changed;
      do {
        changed = false;
        const claimed = await occupiedTargets(current, roots, updates);
        for (const [key, binding] of updates) {
          const type = itemType(inventory.get(key).collection);
          const restored = binding.fields;
          const targets = new Set([restored.path, materializeFavoritePath(restored, roots)?.path]);
          if ([...targets].some((target) => absolute(target) && claimed.has(pathKey(type, target)))) {
            updates.delete(key);
            changed = true;
          }
        }
      } while (changed);
      return {
        ...(updates.size ? { data: updateItems(current, updates) } : {}),
        restoredCount: updates.size, skippedCount: batch.size - updates.size
      };
    });
    if (result.success) batches.delete(batchId);
    return result;
  }

  return { plan, commit, undo };
}

module.exports = { createFavoriteRepair };
