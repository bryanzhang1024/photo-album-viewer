const { app, ipcMain, BrowserWindow, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { createHash, randomUUID } = require('crypto');
const { isDeepStrictEqual, promisify } = require('util');
const { inspectFavorite, captureFavoriteIdentity, matchesTrashedFile, sameFileSnapshot } = require('./FavoriteIdentity');
const { createFavoriteRepair } = require('./FavoriteRepair');
const { getPortableRelativePath } = require('../../common/path-codec');
const CHANNELS = require(path.join(__dirname, '..', '..', 'common', 'ipc-channels.js'));
const {
  attachFavoritesLocators,
  favoriteFolderDisplayKey,
  getFavoriteCosSetId,
  materializeAlbumPreviewPaths,
  materializeFavoritesData
} = require(path.join(__dirname, '..', '..', 'common', 'favorite-locator.js'));

const readFile = promisify(fs.readFile);
const writeFile = promisify(fs.writeFile);
const rename = promisify(fs.rename);
const unlink = promisify(fs.unlink);

const FAVORITES_FILE_PATH = path.join(app.getPath('userData'), 'favorites.json');
const COLLECTIONS = ['folders', 'albums', 'images'];
const IDENTITY_BATCH_SIZE = 8;
let favoritesWatcher = null;
let watcherRestartTimer = null;
let watchDebounceTimer = null;
let sourceRootService = null;
let listAdditionalRoots = () => [];
let identityTimer = null;
let identitySweep = null;
let identitySweepRequested = false;
let lastIdentitySweep = 0;
let saveChain = Promise.resolve();
let writeSequence = 0;
let broadcastSeq = 0;
let lastBroadcastRevision;

function enqueueSave(task) {
  const next = saveChain.then(task, task);
  saveChain = next.catch(() => {});
  return next;
}

function hashContents(contents) {
  return createHash('sha256').update(contents).digest('hex');
}

async function writeFavoritesAtomic(data, expectedRevision) {
  const serialized = JSON.stringify(data, null, 2);
  const tempPath = `${FAVORITES_FILE_PATH}.${process.pid}.${++writeSequence}.tmp`;
  try {
    await writeFile(tempPath, serialized, 'utf8');
    // Recheck after asynchronous projection and temp-file I/O: another process
    // may have restored the file since the transaction began.
    if (expectedRevision !== undefined) {
      const diskRevision = await readFile(FAVORITES_FILE_PATH).then(hashContents, (error) => {
        if (error?.code === 'ENOENT') return null;
        throw error;
      });
      if (diskRevision !== expectedRevision) {
        await unlink(tempPath).catch(() => {});
        return null;
      }
    }
    await rename(tempPath, FAVORITES_FILE_PATH);
    return hashContents(serialized);
  } catch (error) {
    await unlink(tempPath).catch(() => {});
    throw error;
  }
}

function broadcastFavorites(projected, contentRevision) {
  const payload = { ...projected, contentRevision, broadcastSeq: ++broadcastSeq };
  lastBroadcastRevision = contentRevision;
  BrowserWindow.getAllWindows().forEach((window) => {
    if (window.webContents && !window.webContents.isDestroyed()) {
      window.webContents.send(CHANNELS.FAVORITES_UPDATED, payload);
    }
  });
  return payload;
}

function scheduleWatcherRestart(delayMs = 1000) {
  if (watcherRestartTimer) {
    return;
  }

  watcherRestartTimer = setTimeout(() => {
    watcherRestartTimer = null;
    startFavoritesWatcher().catch((error) => {
      console.error('重新启动收藏文件监听失败:', error);
    });
  }, delayMs);

  if (typeof watcherRestartTimer.unref === 'function') {
    watcherRestartTimer.unref();
  }
}

async function readFavoritesFile() {
  const raw = await readFile(FAVORITES_FILE_PATH);
  return { data: JSON.parse(raw.toString('utf8')), contentRevision: hashContents(raw) };
}

// Called only inside the save queue. Re-read in case a queued save already created the file.
async function loadOrInitializeFavorites() {
  try {
    return await readFavoritesFile();
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    const defaultData = {
      folders: [],
      albums: [],
      images: [],
      collections: [],
      version: 1,
      lastModified: Date.now()
    };
    const contentRevision = await writeFavoritesAtomic(defaultData);
    return { data: defaultData, contentRevision };
  }
}

async function loadFavoritesRecord() {
  try {
    return await readFavoritesFile();
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    return enqueueSave(loadOrInitializeFavorites);
  }
}

async function loadFavoritesInternal() {
  return (await loadFavoritesRecord()).data;
}

async function loadFavoriteRoots() {
  let sources = [];
  let sourceRegistryUnavailable = false;
  try {
    if (sourceRootService) sources = await sourceRootService.listSourceRoots();
  } catch (error) {
    if (!['SOURCE_ROOT_REGISTRY_CORRUPT', 'SOURCE_ROOT_REGISTRY_READ_FAILED'].includes(error?.code)) throw error;
    sourceRegistryUnavailable = true;
  }
  return { roots: [...sources, ...listAdditionalRoots()], sourceRegistryUnavailable };
}

function requiresUnavailableSource(collection, item, { roots, sourceRegistryUnavailable }) {
  if (!sourceRegistryUnavailable || getFavoriteCosSetId(item) || getFavoriteCosSetId(item?.identity)) return false;
  if (collection === 'images') return Boolean(item?.sourceId || item?.identity?.location?.sourceId);
  // Even path-only ordinary directories need the registry to open as a folder
  // view. Legacy Cos entries can still be resolved under a known Cos root.
  return !roots.some(({ rootPath }) => getPortableRelativePath(rootPath, item.path) !== null);
}

function inspectFavoriteWithSources(collection, item, sources) {
  if (requiresUnavailableSource(collection, item, sources)) {
    return { status: 'offline', reason: 'source-registry-unavailable', path: item.path };
  }
  return inspectFavorite(collection, item, sources.roots);
}

async function loadFavoritesForRenderer() {
  const sequenceAtRead = broadcastSeq;
  const { data, contentRevision } = await loadFavoritesRecord();
  const { roots } = await loadFavoriteRoots();
  return { ...await projectForRenderer(data, roots), contentRevision, broadcastSeq: sequenceAtRead };
}

function favoriteEntries(data) {
  return COLLECTIONS.flatMap((collection) => (Array.isArray(data[collection]) ? data[collection] : [])
    .filter((item) => typeof item?.id === 'string')
    .map((item) => ({ collection, item })));
}

async function projectForRenderer(data, roots) {
  const projected = materializeFavoritesData(data, roots);
  for (const collection of COLLECTIONS) {
    if (!Array.isArray(data[collection])) continue;
    for (const [index, item] of data[collection].entries()) {
      if (typeof item?.path !== 'string' || projected[collection][index]?.path === item.path) continue;
      const status = await inspectFavorite(collection, item, roots);
      if (status.status === 'available' && status.path === item.path) {
        projected[collection][index] = collection === 'albums' ? materializeAlbumPreviewPaths(item) : item;
      }
    }
  }
  return projected;
}

function scheduleIdentityBackfill(data, immediate = false) {
  if (!favoriteEntries(data).some(({ item }) => !item.identity)) return;
  if (identityTimer || (!immediate && Date.now() - lastIdentitySweep < 30_000)) return;
  if (identitySweep) {
    identitySweepRequested ||= immediate;
    return;
  }
  identityTimer = setTimeout(() => {
    identityTimer = null;
    identitySweep = backfillIdentities().catch((error) => {
      console.error('收藏身份补录失败:', error);
    }).finally(async () => {
      identitySweep = null;
      lastIdentitySweep = Date.now();
      if (identitySweepRequested) {
        identitySweepRequested = false;
        const current = await loadFavoritesInternal().catch(() => null);
        if (current) scheduleIdentityBackfill(current, true);
      }
    });
  }, 500);
  identityTimer.unref?.();
}

async function backfillIdentities() {
  const sources = await loadFavoriteRoots();
  const { roots } = sources;
  const data = await loadFavoritesInternal();
  const pending = favoriteEntries(data).filter(({ collection, item }) =>
    !item.identity && !requiresUnavailableSource(collection, item, sources));
  for (let start = 0; start < pending.length; start += IDENTITY_BATCH_SIZE) {
    const patches = new Map();
    for (const { collection, item } of pending.slice(start, start + IDENTITY_BATCH_SIZE)) {
      const identity = await captureFavoriteIdentity(collection, item, roots);
      if (identity) patches.set(`${collection}:${item.id}`, { item, identity });
    }
    if (!patches.size) continue;
    await transactFavorites(undefined, (current, currentRoots) => {
      if (!isDeepStrictEqual(roots, currentRoots)) return {};
      const next = { ...current };
      let changed = false;
      for (const collection of COLLECTIONS) {
        if (!Array.isArray(current[collection])) continue;
        next[collection] = current[collection].map((item) => {
          const patch = patches.get(`${collection}:${item?.id}`);
          if (!patch || !isDeepStrictEqual(item, patch.item)) return item;
          changed = true;
          return { ...item, identity: patch.identity };
        });
      }
      return changed ? { data: next } : {};
    });
  }
}

async function favoritesConflict(current, expectedVersion) {
  const { roots } = await loadFavoriteRoots();
  const { data, contentRevision } = current;
  return {
    success: false,
    conflict: true,
    error: '版本冲突，请刷新后重试',
    currentVersion: data.version,
    expectedVersion,
    currentData: { ...await projectForRenderer(data, roots), contentRevision, broadcastSeq }
  };
}

function transactFavorites(expectedVersion, mutate, expectedContentRevision) {
  return enqueueSave(async () => {
    try {
      const record = await loadOrInitializeFavorites();
      const current = record.data;
      if ((expectedVersion !== undefined && (current.version ?? null) !== expectedVersion)
        || (expectedContentRevision !== undefined && record.contentRevision !== expectedContentRevision)) {
        return await favoritesConflict(record, expectedVersion);
      }
      const { roots } = await loadFavoriteRoots();
      const { data, ...result } = await mutate(current, roots);
      if (!data) return { success: true, version: current.version, ...result };
      const next = { ...data, version: (current.version || 1) + 1, lastModified: Date.now() };
      const materialized = await projectForRenderer(next, roots);
      const contentRevision = await writeFavoritesAtomic(next, record.contentRevision);
      if (!contentRevision) return await favoritesConflict(await loadOrInitializeFavorites(), expectedVersion);
      const published = broadcastFavorites(materialized, contentRevision);
      return { success: true, ...result, version: next.version, data: published };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });
}

// Renderer snapshots contain projected paths, and may merge folder/album
// duplicates for display. Only an explicit repair may replace stored evidence.
async function mergeRendererSave(current, incoming, roots) {
  const { broadcastSeq: _sequence, contentRevision: _revision, ...payload } = incoming;
  const located = attachFavoritesLocators(payload, roots.filter((root) => root.sourceId));
  const next = { ...current, ...located };
  const existing = favoriteEntries(current);
  const recordKey = (collection, id) => `${collection}:${id}`;
  const byId = new Map(existing.map(({ collection, item }) => [recordKey(collection, item.id), item]));
  const folderKeys = new Set();
  const submittedIds = new Set();
  for (const collection of COLLECTIONS) {
    if (!Array.isArray(located[collection])) continue;
    next[collection] = located[collection].map((item) => {
      if (collection !== 'images' && typeof item?.path === 'string') folderKeys.add(favoriteFolderDisplayKey(item));
      const key = recordKey(collection, item?.id);
      const previous = byId.get(key);
      if (!previous) return item;
      submittedIds.add(key);
      const stored = { ...item, ...previous };
      if (!previous.identity) delete stored.identity;
      if (!previous.sourceId && item.path === previous.path && item.sourceId) {
        stored.sourceId = item.sourceId;
        stored.relativePath = item.relativePath;
      }
      return stored;
    });
  }
  if (!folderKeys.size) return next;
  const projectedCurrent = await projectForRenderer(current, roots);
  for (const collection of ['folders', 'albums']) {
    if (!Array.isArray(located[collection])) continue;
    if (!Array.isArray(current[collection])) continue;
    for (const [index, item] of current[collection].entries()) {
      if (typeof item?.id !== 'string' || submittedIds.has(recordKey(collection, item.id))) continue;
      if (folderKeys.has(favoriteFolderDisplayKey(projectedCurrent[collection][index]))) next[collection].push(item);
    }
  }
  return next;
}

// Inspect while the file still exists. Keep the original records so cleanup
// can't remove another favorite that was added or repaired during the move.
async function captureTrashedImageFavorites(filePath, stats, { includeAliases = false } = {}) {
  const current = await loadFavoritesInternal();
  if (!Array.isArray(current.images) || !current.images.length) return [];
  const sources = await loadFavoriteRoots();
  const projected = await projectForRenderer(current, sources.roots);
  const matched = [];
  for (const [index, image] of projected.images.entries()) {
    if (requiresUnavailableSource('images', image, sources)) continue;
    if (typeof image?.path !== 'string' || !path.isAbsolute(image.path)) continue;
    let matches = path.resolve(image.path) === filePath;
    if (!matches && includeAliases && path.basename(image.path) === path.basename(filePath)) {
      matches = await fs.promises.realpath(image.path).catch(() => null) === filePath;
    }
    if (matches && await matchesTrashedFile(image, image.path, stats)) matched.push(current.images[index]);
  }
  return matched;
}

async function captureTrashedSetFavorites(albumPath, stats, { setId } = {}) {
  const current = await loadFavoritesInternal();
  const sources = await loadFavoriteRoots();
  const projected = await projectForRenderer(current, sources.roots);
  const realAlbum = await fs.promises.realpath(albumPath);
  const matched = [];
  for (const collection of COLLECTIONS) {
    if (!Array.isArray(projected[collection])) continue;
    for (const [index, item] of projected[collection].entries()) {
      if (typeof item?.path !== 'string' || !path.isAbsolute(item.path)) continue;
      if (requiresUnavailableSource(collection, item, sources)) continue;
      const itemSetId = getFavoriteCosSetId(item) || getFavoriteCosSetId(item.identity);
      if (setId && itemSetId && itemSetId !== setId) continue;
      const candidate = path.resolve(item.path);
      if (collection === 'images') {
        const relative = [realAlbum, albumPath].map((root) => path.relative(root, candidate))
          .find((name) => name && name !== '..' && !name.startsWith(`..${path.sep}`) && !path.isAbsolute(name));
        if (!relative) continue;
        const realFile = await fs.promises.realpath(candidate).catch(() => null);
        // A shortcut under the album is not the favorite's physical image.
        if (realFile !== path.join(realAlbum, relative)) continue;
        const file = await fs.promises.lstat(realFile).catch(() => null);
        if (!file?.isFile() || !await matchesTrashedFile(item, realFile, file)) continue;
      } else {
        if (candidate !== realAlbum && candidate !== albumPath) continue;
        const status = await inspectFavorite(collection, { ...item, path: candidate });
        if (status.status !== 'available') continue;
      }
      matched.push({ collection, item: current[collection][index] });
    }
  }
  const verified = await fs.promises.lstat(albumPath);
  if (!verified.isDirectory() || verified.dev !== stats.dev || verified.ino !== stats.ino) {
    throw new Error('套图目录已变化，无法确认关联收藏');
  }
  return matched;
}

async function removeTrashedSetFavorites(captured) {
  if (!captured.length) return;
  const result = await transactFavorites(undefined, (current) => {
    const next = { ...current };
    let changed = false;
    for (const collection of COLLECTIONS) {
      if (!Array.isArray(current[collection])) continue;
      const byPath = new Map();
      for (const entry of captured) {
        if (entry.collection !== collection) continue;
        const items = byPath.get(entry.item.path) || [];
        items.push(entry.item);
        byPath.set(entry.item.path, items);
      }
      next[collection] = current[collection].filter(item =>
        !byPath.get(item?.path)?.some(original => isDeepStrictEqual(item, original)));
      changed ||= next[collection].length !== current[collection].length;
    }
    return changed ? { data: next } : {};
  });
  if (!result.success) throw new Error(result.error);
}

async function rebindMovedImages(captured, { stats: expected, ...destination }) {
  if (!captured.length) return;
  const result = await transactFavorites(undefined, async (current, roots) => {
    const images = current.images;
    if (!Array.isArray(images)) return {};
    const matches = images.map(image => captured.some(item => isDeepStrictEqual(image, item)));
    if (!matches.includes(true)) return {};
    const check = async () => {
      const stats = await fs.promises.lstat(destination.path);
      if (!stats.isFile() || stats.dev !== expected.dev || stats.ino !== expected.ino
        || stats.mtimeMs !== expected.mtimeMs || stats.size !== expected.size) {
        throw new Error('移到新位置的图片已变化');
      }
      return stats;
    };
    const before = await check();
    const identity = await captureFavoriteIdentity('images', destination, roots);
    if (!identity || !sameFileSnapshot(before, await check())) throw new Error('无法确认收藏的新位置');
    return { data: { ...current, images: images.map((image, index) => matches[index] ? {
      ...image, ...destination, albumName: path.basename(destination.albumPath),
      size: before.size, lastModified: before.mtimeMs, identity
    } : image) } };
  });
  if (!result.success) throw new Error(result.error);
}

async function removeTrashedImages(captured) {
  if (!captured.length) return;
  const result = await transactFavorites(undefined, (current) => {
    if (!Array.isArray(current.images)) return {};
    const images = current.images.filter(image => !captured.some(item => isDeepStrictEqual(image, item)));
    return images.length === current.images.length ? {} : { data: { ...current, images } };
  });
  if (!result.success) throw new Error(result.error);
}

async function startFavoritesWatcher() {
  try {
    if (favoritesWatcher) {
      favoritesWatcher.close();
      favoritesWatcher = null;
    }
    // 确保收藏文件存在后再监听，避免首次启动时 ENOENT
    await loadFavoritesInternal();

    // Watch the containing directory so atomic replacements don't detach
    // the listener from favorites.json or mask a quick external restore.
    const watcher = fs.watch(path.dirname(FAVORITES_FILE_PATH), (_event, filename) => {
      if (favoritesWatcher !== watcher || (filename && filename !== path.basename(FAVORITES_FILE_PATH))) return;
      if (watchDebounceTimer) clearTimeout(watchDebounceTimer);
      watchDebounceTimer = setTimeout(() => {
        watchDebounceTimer = null;
        enqueueSave(async () => {
          const { data, contentRevision } = await loadOrInitializeFavorites();
          if (contentRevision === lastBroadcastRevision) return;
          const { roots } = await loadFavoriteRoots();
          broadcastFavorites(await projectForRenderer(data, roots), contentRevision);
        }).catch((error) => console.error('文件监听处理失败:', error));
      }, 120);
      watchDebounceTimer.unref?.();
    });
    watcher.on?.('error', (error) => {
      if (favoritesWatcher !== watcher) return;
      console.error('收藏文件监听失败:', error);
      scheduleWatcherRestart();
    });
    favoritesWatcher = watcher;
  } catch (error) {
    console.error('启动文件监听失败:', error);
    scheduleWatcherRestart();
  }
}

function stopFavoritesWatcher() {
  identitySweepRequested = false;
  if (favoritesWatcher) {
    favoritesWatcher.close();
    favoritesWatcher = null;
  }
  if (watcherRestartTimer) {
    clearTimeout(watcherRestartTimer);
    watcherRestartTimer = null;
  }
  if (watchDebounceTimer) {
    clearTimeout(watchDebounceTimer);
    watchDebounceTimer = null;
  }
  if (identityTimer) {
    clearTimeout(identityTimer);
    identityTimer = null;
  }
}

function registerIpcHandlers(options = {}) {
  sourceRootService = options.sourceRootService || null;
  listAdditionalRoots = options.listAdditionalRoots || (() => []);
  const repair = createFavoriteRepair({
    loadFavorites: loadFavoritesInternal,
    listSourceRoots: async () => (await loadFavoriteRoots()).roots,
    transact: transactFavorites,
    listCosAlbums: options.listCosAlbums
  });
  const selections = new Map();

  ipcMain.handle(CHANNELS.LOAD_FAVORITES, async () => {
    const data = await loadFavoritesForRenderer();
    scheduleIdentityBackfill(data);
    return data;
  });

  ipcMain.handle(CHANNELS.SAVE_FAVORITES, async (_event, favoritesData, expectedVersion) => {
    const result = await transactFavorites(expectedVersion ?? null, async (current, roots) => ({
      data: await mergeRendererSave(current, favoritesData, roots)
    }), favoritesData?.contentRevision ?? null);
    if (result.data) scheduleIdentityBackfill(result.data, true);
    return result;
  });

  ipcMain.handle(CHANNELS.INSPECT_FAVORITES, async (_event, { collection, id } = {}) => {
    const { data, contentRevision } = await loadFavoritesRecord();
    const sources = await loadFavoriteRoots();
    const items = [];
    for (const entry of favoriteEntries(data)) {
      if ((collection && entry.collection !== collection) || (id && entry.item.id !== id)) continue;
      const { status, reason, path: effectivePath } = await inspectFavoriteWithSources(entry.collection, entry.item, sources);
      items.push({ collection: entry.collection, id: entry.item.id, status, reason, path: effectivePath });
    }
    scheduleIdentityBackfill(data);
    return { version: data.version, contentRevision, items };
  });

  ipcMain.handle(CHANNELS.CHOOSE_FAVORITE_REPAIR_LOCATION, async (event, type) => {
    if (type !== 'file' && type !== 'directory') throw new Error('无效的定位类型');
    const parent = BrowserWindow.fromWebContents?.(event.sender);
    const request = { properties: [type === 'file' ? 'openFile' : 'openDirectory'] };
    const result = await (parent ? dialog.showOpenDialog(parent, request) : dialog.showOpenDialog(request));
    if (result.canceled || !result.filePaths[0]) return null;
    const selectedPath = result.filePaths[0];
    if (options.approveRepairLocation && !await options.approveRepairLocation(selectedPath)) {
      throw new Error('所选位置不可访问，请选择具体的照片或文件夹');
    }
    const selectionId = randomUUID();
    if (selections.size >= 32) selections.delete(selections.keys().next().value);
    selections.set(selectionId, { path: selectedPath, type, sender: event.sender });
    return { selectionId, path: selectedPath };
  });

  ipcMain.handle(CHANNELS.PLAN_FAVORITE_REPAIR, (event, { collection, id, selectionId } = {}) => {
    if (selectionId === undefined) return repair.plan({ collection, id });
    const selection = selections.get(selectionId);
    if (!selection || selection.sender !== event.sender) throw new Error('请重新选择定位位置');
    if (selection.type === 'file' && (collection !== 'images' || !id)) throw new Error('请先选择需要定位的图片');
    selections.delete(selectionId);
    return repair.plan({ collection, id, ...(id
      ? { targetPath: selection.path }
      : { scopePath: selection.path }) });
  });
  ipcMain.handle(CHANNELS.COMMIT_FAVORITE_REPAIR, async (_event, request) => {
    const result = await repair.commit(request);
    if (result.data) scheduleIdentityBackfill(result.data, true);
    return result;
  });
  ipcMain.handle(CHANNELS.UNDO_FAVORITE_REPAIR, (_event, request) => repair.undo(request));
  ipcMain.handle(CHANNELS.OPEN_FAVORITE_FOLDER, async (_event, { collection, id } = {}) => {
    if (!['folders', 'albums'].includes(collection) || typeof id !== 'string') return null;
    const data = await loadFavoritesInternal();
    const matches = data[collection]?.filter((entry) => entry?.id === id) || [];
    if (matches.length !== 1) return null;
    const [item] = matches;
    return options.openFavoriteFolder?.(item, async () =>
      inspectFavoriteWithSources(collection, item, await loadFavoriteRoots())
    ) ?? null;
  });
}

module.exports = {
  startFavoritesWatcher,
  stopFavoritesWatcher,
  captureTrashedImageFavorites,
  removeTrashedImages,
  captureTrashedSetFavorites,
  removeTrashedSetFavorites,
  rebindMovedImages,
  registerIpcHandlers
};
