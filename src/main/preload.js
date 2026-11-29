const { contextBridge, ipcRenderer, webUtils } = require('electron');
const CHANNELS = require('../common/ipc-channels');

let crypto = null;
try {
  crypto = require('crypto');
} catch (error) {
  // Keep preload alive even when crypto is unavailable.
}

const INVOKE_CHANNELS = new Set([
  CHANNELS.SELECT_DIRECTORY,
  CHANNELS.SCAN_NAVIGATION_LEVEL,
  CHANNELS.GET_DIRECTORY_LEVEL_V1,
  CHANNELS.LOAD_SOURCE_ROOTS_V1,
  CHANNELS.SAVE_SOURCE_ROOT_V1,
  CHANNELS.REMOVE_SOURCE_ROOT_V1,
  CHANNELS.REORDER_SOURCE_ROOTS_V1,
  CHANNELS.WATCH_DIRECTORY_V1,
  CHANNELS.VALIDATE_NAVIGATION_TARGET_V1,
  CHANNELS.RESOLVE_DROPPED_FOLDERS,
  CHANNELS.GET_IMAGE_THUMBNAIL,
  CHANNELS.GET_THUMBNAIL,
  CHANNELS.GET_BATCH_THUMBNAILS,
  CHANNELS.CANCEL_THUMBNAILS,
  CHANNELS.GET_ALBUM_IMAGES,
  CHANNELS.GET_ALBUM_IMAGE_COUNT,
  CHANNELS.UPDATE_PERFORMANCE_SETTINGS,
  CHANNELS.GET_CACHE_STATS,
  CHANNELS.SAVE_FAVORITES,
  CHANNELS.LOAD_FAVORITES,
  CHANNELS.CLEAR_THUMBNAIL_CACHE,
  CHANNELS.SHOW_IN_FOLDER,
  CHANNELS.COPY_IMAGE_TO_CLIPBOARD,
  CHANNELS.COPY_IMAGES_TO_CLIPBOARD,
  CHANNELS.COPY_PATHS_TO_CLIPBOARD,
  CHANNELS.TRASH_IMAGE,
  CHANNELS.CREATE_NEW_WINDOW,
  CHANNELS.CREATE_NEW_INSTANCE,
  CHANNELS.GET_WINDOWS_INFO,
  CHANNELS.SCAN_DIRECTORY_TREE,
  CHANNELS.COS_GET_PERSON_STATE,
  CHANNELS.COS_SET_PERSON_LIKED,
  CHANNELS.COS_GET_STATUS,
  CHANNELS.COS_SELECT_ROOT,
  CHANNELS.COS_REMOVE_ROOT,
  CHANNELS.COS_REFRESH,
  CHANNELS.COS_LIST_CHARACTERS,
  CHANNELS.COS_LIST_LOOKS,
  CHANNELS.COS_LIST_COSERS,
  CHANNELS.COS_LIST_SETS,
  CHANNELS.COS_LIST_SET_IDS,
  CHANNELS.COS_LIST_RANDOM_SET_IDS,
  CHANNELS.COS_GET_SET,
  CHANNELS.COS_GET_SET_IMAGES,
  CHANNELS.COS_GET_SET_ALBUM_PATH,
  CHANNELS.COS_GET_MEDIA_THUMBNAIL,
  CHANNELS.COS_GET_MEDIA_PATH,
  CHANNELS.COS_SHOW_SET_IN_FOLDER,
  CHANNELS.COS_OPEN_IN_PICTUREVIEW,
  CHANNELS.OPEN_SETTINGS_WINDOW,
  CHANNELS.LIST_DIRECTORY_FILES_V1,
  CHANNELS.GET_FOLDER_COVER_V1,
  CHANNELS.OPEN_PATH_EXTERNAL
]);

const SEND_CHANNELS = new Set([
  CHANNELS.DRAG_IMAGES
]);

const LISTEN_CHANNELS = new Set([
  CHANNELS.FAVORITES_UPDATED,
  CHANNELS.SCAN_NAVIGATION_PROGRESS,
  CHANNELS.COS_INDEX_PROGRESS,
  CHANNELS.COS_LIBRARY_UPDATED,
  CHANNELS.MENU_COMMAND,
  CHANNELS.DIRECTORY_CHANGED_V1,
  CHANNELS.THUMBNAIL_CACHE_INVALIDATED
]);

function ensureInvokeChannel(channel) {
  if (!INVOKE_CHANNELS.has(channel)) {
    throw new Error(`Blocked IPC invoke channel: ${channel}`);
  }
}

function ensureListenChannel(channel) {
  if (!LISTEN_CHANNELS.has(channel)) {
    throw new Error(`Blocked IPC listen channel: ${channel}`);
  }
}

contextBridge.exposeInMainWorld('electronAPI', {
  platform: process.platform,
  invoke(channel, ...args) {
    ensureInvokeChannel(channel);
    return ipcRenderer.invoke(channel, ...args);
  },
  send(channel, ...args) {
    if (!SEND_CHANNELS.has(channel)) {
      throw new Error(`Blocked IPC send channel: ${channel}`);
    }
    ipcRenderer.send(channel, ...args);
  },
  on(channel, listener) {
    ensureListenChannel(channel);
    if (typeof listener !== 'function') {
      throw new Error('IPC listener must be a function');
    }
    // 只把主进程传的参数交给回调，不把 IpcRendererEvent 暴露出去；
    // 返回取消订阅函数，调用方不用自己保存包装后的引用。
    const wrapped = (_event, ...args) => listener(...args);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  },
  once(channel, listener) {
    ensureListenChannel(channel);
    if (typeof listener !== 'function') {
      throw new Error('IPC listener must be a function');
    }
    const wrapped = (_event, ...args) => listener(...args);
    ipcRenderer.once(channel, wrapped);
  },
  removeListener(channel, listener) {
    ensureListenChannel(channel);
    if (typeof listener !== 'function') {
      return;
    }
    ipcRenderer.removeListener(channel, listener);
  },
  getThumbnailUrl(imagePath, resolution = 600) {
    if (!imagePath || typeof imagePath !== 'string') {
      return null;
    }

    const width = Number(resolution);
    if (!Number.isFinite(width) || width <= 0) {
      return null;
    }

    const height = width * 1.5;
    if (!crypto) {
      // Non-empty placeholder keeps renderer fallback path working.
      return `thumbnail-protocol://fallback-${encodeURIComponent(imagePath)}-${width}.webp`;
    }
    const hash = crypto.createHash('md5').update(imagePath + width + height).digest('hex');
    return `thumbnail-protocol://${hash}.webp`;
  },
  getLocalImageUrl(imagePath) {
    if (!imagePath || typeof imagePath !== 'string') {
      return null;
    }
    return `local-image-protocol://${encodeURIComponent(imagePath)}`;
  },
  getPathForFile(file) {
    if (!file || !webUtils?.getPathForFile) {
      return '';
    }
    return webUtils.getPathForFile(file);
  },
  // Reserved for future disk cache integration.
  saveToDiskCache() {
    return false;
  }
});
