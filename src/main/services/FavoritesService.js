const { app, ipcMain, BrowserWindow, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { randomUUID } = require('crypto');
const { isDeepStrictEqual, promisify } = require('util');
const { inspectFavorite, captureFavoriteIdentity, matchesTrashedFile } = require('./FavoriteIdentity');
const { createFavoriteRepair } = require('./FavoriteRepair');
const CHANNELS = require(path.join(__dirname, '..', '..', 'common', 'ipc-channels.js'));
const {
  attachFavoritesLocators,
  favoriteFolderDisplayKey,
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
let lastBroadcastData;

function enqueueSave(task) {
  const next = saveChain.then(task, task);
  saveChain = next.catch(() => {});
  return next;
}

async function writeFavoritesAtomic(data) {
  const serialized = JSON.stringify(data, null, 2);
  const tempPath = `${FAVORITES_FILE_PATH}.${process.pid}.${++writeSequence}.tmp`;
  try {
    await writeFile(tempPath, serialized, 'utf8');
    await rename(tempPath, FAVORITES_FILE_PATH);
  } catch (error) {
    await unlink(tempPath).catch(() => {});
    throw error;
  }
}

function broadcastFavorites(projected, stored) {
  const payload = { ...projected, broadcastSeq: ++broadcastSeq };
  lastBroadcastData = stored;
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
  return JSON.parse(await readFile(FAVORITES_FILE_PATH, 'utf8'));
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
    await writeFavoritesAtomic(defaultData);
    return defaultData;
  }
}

async function loadFavoritesInternal() {
  try {
    return await readFavoritesFile();
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    return enqueueSave(loadOrInitializeFavorites);
  }
}

async function listSourceRoots() {
  const sources = sourceRootService ? await sourceRootService.listSourceRoots() : [];
  return [...sources, ...listAdditionalRoots()];
}

async function loadFavoritesForRenderer() {
  const sequenceAtRead = broadcastSeq;
  const data = await loadFavoritesInternal();
  return { ...await projectForRenderer(data, await listSourceRoots()), broadcastSeq: sequenceAtRead };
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
  const roots = await listSourceRoots();
  const data = await loadFavoritesInternal();
  const pending = favoriteEntries(data).filter(({ item }) => !item.identity);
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

function transactFavorites(expectedVersion, mutate) {
  return enqueueSave(async () => {
    try {
      const current = await loadOrInitializeFavorites();
      if (expectedVersion !== undefined && (current.version ?? null) !== expectedVersion) {
        return {
          success: false,
          conflict: true,
          error: '版本冲突，请刷新后重试',
          currentVersion: current.version,
          expectedVersion
        };
      }
      const roots = await listSourceRoots();
      const { data, ...result } = await mutate(current, roots);
      if (!data) return { success: true, version: current.version, ...result };
      const next = { ...data, version: (current.version || 1) + 1, lastModified: Date.now() };
      const materialized = await projectForRenderer(next, roots);
      await writeFavoritesAtomic(next);
      const published = broadcastFavorites(materialized, next);
      return { success: true, ...result, version: next.version, data: published };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });
}

// Renderer snapshots contain projected paths, and may merge folder/album
// duplicates for display. Only an explicit repair may replace stored evidence.
async function mergeRendererSave(current, incoming, roots) {
  const { broadcastSeq: _sequence, ...payload } = incoming;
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
async function captureTrashedImageFavorites(filePath, stats) {
  const current = await loadFavoritesInternal();
  if (!Array.isArray(current.images) || !current.images.length) return [];
  const projected = await projectForRenderer(current, await listSourceRoots());
  const matched = [];
  for (const [index, image] of projected.images.entries()) {
    if (typeof image?.path !== 'string' || !path.isAbsolute(image.path)
      || path.resolve(image.path) !== filePath) continue;
    if (await matchesTrashedFile(image, filePath, stats)) matched.push(current.images[index]);
  }
  return matched;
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
          const current = await loadOrInitializeFavorites();
          if (isDeepStrictEqual(current, lastBroadcastData)) return;
          const projected = await projectForRenderer(current, await listSourceRoots());
          broadcastFavorites(projected, current);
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
    listSourceRoots,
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
    const result = await transactFavorites(expectedVersion, async (current, roots) => ({
      data: await mergeRendererSave(current, favoritesData, roots)
    }));
    if (result.data) scheduleIdentityBackfill(result.data, true);
    return result;
  });

  ipcMain.handle(CHANNELS.INSPECT_FAVORITES, async (_event, { collection, id } = {}) => {
    const data = await loadFavoritesInternal();
    const roots = await listSourceRoots();
    const items = [];
    for (const entry of favoriteEntries(data)) {
      if ((collection && entry.collection !== collection) || (id && entry.item.id !== id)) continue;
      const { status, reason, path: effectivePath } = await inspectFavorite(entry.collection, entry.item, roots);
      items.push({ collection: entry.collection, id: entry.item.id, status, reason, path: effectivePath });
    }
    scheduleIdentityBackfill(data);
    return { version: data.version, items };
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
    const status = await inspectFavorite(collection, item, await listSourceRoots());
    if (status.status !== 'available') return null;
    return options.openFavoriteFolder?.(item, status.path) ?? null;
  });
}

module.exports = {
  startFavoritesWatcher,
  stopFavoritesWatcher,
  captureTrashedImageFavorites,
  removeTrashedImages,
  registerIpcHandlers
};
