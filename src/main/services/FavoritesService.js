const { app, ipcMain, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const { promisify } = require('util');
const CHANNELS = require(path.join(__dirname, '..', '..', 'common', 'ipc-channels.js'));
const {
  attachFavoritesLocators,
  materializeFavoritesData,
  materializeFavoritePath
} = require(path.join(__dirname, '..', '..', 'common', 'favorite-locator.js'));

const readFile = promisify(fs.readFile);
const writeFile = promisify(fs.writeFile);
const rename = promisify(fs.rename);
const unlink = promisify(fs.unlink);

const FAVORITES_FILE_PATH = path.join(app.getPath('userData'), 'favorites.json');
let favoritesWatcher = null;
let watcherRestartTimer = null;
let watchDebounceTimer = null;
let sourceRootService = null;
let saveChain = Promise.resolve();
let writeSequence = 0;
let suppressWatchUntil = 0;

function enqueueSave(task) {
  const next = saveChain.then(task, task);
  saveChain = next.catch(() => {});
  return next;
}

async function writeFavoritesAtomic(data) {
  const serialized = JSON.stringify(data, null, 2);
  const tempPath = `${FAVORITES_FILE_PATH}.${process.pid}.${++writeSequence}.tmp`;
  suppressWatchUntil = Date.now() + 350;
  try {
    await writeFile(tempPath, serialized, 'utf8');
    await rename(tempPath, FAVORITES_FILE_PATH);
  } catch (error) {
    await unlink(tempPath).catch(() => {});
    throw error;
  }
}

function broadcastFavorites(payload) {
  BrowserWindow.getAllWindows().forEach((window) => {
    if (window.webContents && !window.webContents.isDestroyed()) {
      window.webContents.send(CHANNELS.FAVORITES_UPDATED, payload);
    }
  });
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
  if (!sourceRootService) return [];
  return await sourceRootService.listSourceRoots();
}

async function loadFavoritesForRenderer() {
  const data = await loadFavoritesInternal();
  return materializeFavoritesData(data, await listSourceRoots());
}

function removeTrashedImages(filePaths) {
  const removedPaths = new Set(filePaths);
  return enqueueSave(async () => {
    const current = await loadOrInitializeFavorites();
    if (!Array.isArray(current.images) || current.images.length === 0) return;

    const roots = await listSourceRoots();
    const images = current.images.filter((image) => {
      const imagePath = materializeFavoritePath(image, roots)?.path;
      return typeof imagePath !== 'string' || !path.isAbsolute(imagePath)
        || !removedPaths.has(path.resolve(imagePath));
    });
    if (images.length === current.images.length) return;

    const next = {
      ...current,
      images,
      version: (current.version || 1) + 1,
      lastModified: Date.now()
    };
    await writeFavoritesAtomic(next);
    broadcastFavorites(materializeFavoritesData(next, roots));
  });
}

async function startFavoritesWatcher() {
  try {
    if (favoritesWatcher) {
      favoritesWatcher.close();
      favoritesWatcher = null;
    }
    // 确保收藏文件存在后再监听，避免首次启动时 ENOENT
    await loadFavoritesInternal();

    const watcher = fs.watch(FAVORITES_FILE_PATH, (eventType) => {
      if (favoritesWatcher !== watcher) return;
      if (eventType === 'rename') {
        // 原子 rename 也会触发 rename 事件；重建监听并在非自身写入时同步
        scheduleWatcherRestart(300);
        if (Date.now() < suppressWatchUntil) return;
      }

      if (eventType === 'change' || eventType === 'rename') {
        if (Date.now() < suppressWatchUntil) return;
        if (watchDebounceTimer) clearTimeout(watchDebounceTimer);
        watchDebounceTimer = setTimeout(async () => {
          watchDebounceTimer = null;
          try {
            const favoritesData = await loadFavoritesForRenderer();
            broadcastFavorites(favoritesData);
          } catch (error) {
            console.error('文件监听处理失败:', error);
          }
        }, 120);
        if (typeof watchDebounceTimer.unref === 'function') {
          watchDebounceTimer.unref();
        }
      }
    });
    favoritesWatcher = watcher;
  } catch (error) {
    console.error('启动文件监听失败:', error);
    scheduleWatcherRestart();
  }
}

function stopFavoritesWatcher() {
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
}

function registerIpcHandlers(options = {}) {
  sourceRootService = options.sourceRootService || null;

  ipcMain.handle(CHANNELS.LOAD_FAVORITES, async () => {
    return await loadFavoritesForRenderer();
  });

  ipcMain.handle(CHANNELS.SAVE_FAVORITES, async (event, favoritesData, expectedVersion) => {
    return enqueueSave(async () => {
      try {
        const currentData = await loadOrInitializeFavorites();
        if (expectedVersion !== undefined && currentData.version !== expectedVersion) {
          return {
            success: false,
            conflict: true,
            error: '版本冲突，请刷新后重试',
            currentVersion: currentData.version,
            expectedVersion
          };
        }
        const roots = await listSourceRoots();
        const locatedData = attachFavoritesLocators(favoritesData, roots);
        const enhancedData = {
          ...locatedData,
          version: (currentData.version || 1) + 1,
          lastModified: Date.now()
        };
        await writeFavoritesAtomic(enhancedData);
        const materialized = materializeFavoritesData(enhancedData, roots);
        broadcastFavorites(materialized);
        return { success: true, version: enhancedData.version, data: materialized };
      } catch (error) {
        console.error('保存收藏数据失败:', error);
        return { success: false, error: error.message };
      }
    });
  });
}

module.exports = {
  startFavoritesWatcher,
  stopFavoritesWatcher,
  removeTrashedImages,
  registerIpcHandlers
};
