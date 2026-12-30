const { contextBridge, ipcRenderer, webUtils } = require('electron');
const CHANNELS = require('../common/ipc-channels');

const INVOKE_CHANNELS = new Set([
  CHANNELS.SELECT_DIRECTORY,
  CHANNELS.GET_DIRECTORY_LEVEL_V1,
  CHANNELS.LOAD_SOURCE_ROOTS_V1,
  CHANNELS.SAVE_SOURCE_ROOT_V1,
  CHANNELS.REMOVE_SOURCE_ROOT_V1,
  CHANNELS.REORDER_SOURCE_ROOTS_V1,
  CHANNELS.WATCH_DIRECTORY_V1,
  CHANNELS.RESOLVE_DROPPED_FOLDERS,
  CHANNELS.GET_THUMBNAIL,
  CHANNELS.CANCEL_THUMBNAILS,
  CHANNELS.GET_IMAGE_METADATA,
  CHANNELS.CONFIRM_DIALOG,
  CHANNELS.GET_CACHE_STATS,
  CHANNELS.SAVE_FAVORITES,
  CHANNELS.LOAD_FAVORITES,
  CHANNELS.INSPECT_FAVORITES,
  CHANNELS.PLAN_FAVORITE_REPAIR,
  CHANNELS.CHOOSE_FAVORITE_REPAIR_LOCATION,
  CHANNELS.COMMIT_FAVORITE_REPAIR,
  CHANNELS.UNDO_FAVORITE_REPAIR,
  CHANNELS.OPEN_FAVORITE_FOLDER,
  CHANNELS.CLEAR_THUMBNAIL_CACHE,
  CHANNELS.SHOW_IN_FOLDER,
  CHANNELS.COPY_IMAGE_TO_CLIPBOARD,
  CHANNELS.COPY_IMAGES_TO_CLIPBOARD,
  CHANNELS.COPY_PATHS_TO_CLIPBOARD,
  CHANNELS.PASTE_TEXT,
  CHANNELS.TRASH_IMAGE,
  CHANNELS.MOVE_IMAGES,
  CHANNELS.CREATE_NEW_INSTANCE,
  CHANNELS.COS_GET_PERSON_STATE,
  CHANNELS.COS_GET_CHARACTER_PIN_STATE,
  CHANNELS.COS_SET_PERSON_LIKED,
  CHANNELS.COS_SET_CHARACTER_PINNED,
  CHANNELS.COS_GET_STATUS,
  CHANNELS.COS_SELECT_ROOT,
  CHANNELS.COS_REMOVE_ROOT,
  CHANNELS.COS_REFRESH,
  CHANNELS.COS_LIST_CHARACTERS,
  CHANNELS.COS_LIST_LOOKS,
  CHANNELS.COS_LIST_COSERS,
  CHANNELS.COS_LIST_WORKS,
  CHANNELS.COS_LIST_STYLES,
  CHANNELS.COS_LIST_SETS,
  CHANNELS.COS_LIST_SET_IDS,
  CHANNELS.COS_LIST_RANDOM_SET_IDS,
  CHANNELS.COS_GET_SET,
  CHANNELS.COS_GET_SET_IMAGES,
  CHANNELS.COS_TRASH_SET,
  CHANNELS.COS_GET_MEDIA_THUMBNAIL,
  CHANNELS.COS_GET_MEDIA_PATH,
  CHANNELS.COS_SHOW_SET_IN_FOLDER,
  CHANNELS.OPEN_SETTINGS_WINDOW,
  CHANNELS.UPDATE_APP_MENU,
  CHANNELS.GET_WINDOW_FULLSCREEN,
  CHANNELS.TOGGLE_WINDOW_FULLSCREEN,
  CHANNELS.LIST_DIRECTORY_FILES_V1,
  CHANNELS.GET_FOLDER_COVER_V1,
  CHANNELS.OPEN_PATH_EXTERNAL
  ,CHANNELS.RECENT_COMICS_GET
  ,CHANNELS.RECENT_COMICS_SAVE_RANGE
  ,CHANNELS.RECENT_COMICS_REMOVE_RANGE
  ,CHANNELS.RECENT_COMICS_REFRESH
  ,CHANNELS.RECENT_COMICS_MARK_VIEWED
]);

const SEND_CHANNELS = new Set([
  CHANNELS.DRAG_IMAGES
]);

const LISTEN_CHANNELS = new Set([
  CHANNELS.FAVORITES_UPDATED,
  CHANNELS.COS_INDEX_PROGRESS,
  CHANNELS.COS_LIBRARY_UPDATED,
  CHANNELS.COS_SET_UPDATED,
  CHANNELS.COS_PERSON_STATE_UPDATED,
  CHANNELS.COS_CHARACTER_PIN_STATE_UPDATED,
  CHANNELS.SOURCE_ROOTS_UPDATED_V1,
  CHANNELS.MENU_COMMAND,
  CHANNELS.WINDOW_FULLSCREEN_CHANGED,
  CHANNELS.DIRECTORY_CHANGED_V1,
  CHANNELS.IMAGES_MOVED,
  CHANNELS.THUMBNAIL_CACHE_INVALIDATED
  ,CHANNELS.RECENT_COMICS_UPDATED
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
  getLocalImageUrl(imagePath, version, retry = false) {
    if (!imagePath || typeof imagePath !== 'string') {
      return null;
    }
    const query = new URLSearchParams();
    if (typeof version === 'string' && version) query.set('v', version);
    if (retry === true) query.set('retry', '1');
    const encodedQuery = query.toString();
    return `local-image-protocol://${encodeURIComponent(imagePath)}${encodedQuery ? `?${encodedQuery}` : ''}`;
  },
  getPathForFile(file) {
    if (!file || !webUtils?.getPathForFile) {
      return '';
    }
    return webUtils.getPathForFile(file);
  }
});
