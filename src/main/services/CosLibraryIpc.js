const fs = require('fs/promises');
const CHANNELS = require('../../common/ipc-channels');

function registerCosLibraryIpcHandlers({
  ipcMain,
  service,
  dialog,
  shell,
  favorites,
  thumbnailService,
  getDialogWindow = () => null,
  assertAllowedPath = () => true,
  withThumbnailLease = (_sender, _path, request) => request(() => true),
  thumbnailResolution = () => 600,
  broadcast = () => {}
}) {
  service.subscribe?.(({ type, payload }) => {
    if (type === 'progress') broadcast(CHANNELS.COS_INDEX_PROGRESS, payload);
    if (type === 'set') broadcast(CHANNELS.COS_SET_UPDATED, payload);
    if (type === 'characters') broadcast(CHANNELS.COS_CHARACTER_PIN_STATE_UPDATED, payload);
    if (type === 'people') broadcast(CHANNELS.COS_PERSON_STATE_UPDATED, payload);
    if (type === 'status') {
      broadcast(CHANNELS.COS_LIBRARY_UPDATED, { ...payload, type: payload.refreshing ? 'index-status' : 'index-ready' });
    }
  });
  const withService = (handler) => async (...args) => {
    // initialize() returns a full status summary even when already ready.
    // Repeating that work per cover blocks the main thread and delays image responses.
    if (!service.initialized || service.initializing) await service.initialize();
    return handler(...args);
  };
  ipcMain.handle(CHANNELS.COS_GET_PERSON_STATE, withService((_event, options) => (
    options?.reload === true ? service.reloadPersonState() : service.getPersonState()
  )));
  ipcMain.handle(CHANNELS.COS_SET_PERSON_LIKED, withService(async (_event, id, liked) => service.setPersonLiked(id, liked)));

  ipcMain.handle(CHANNELS.COS_GET_CHARACTER_PIN_STATE, withService((_event, options) => (
    options?.reload === true ? service.reloadCharacterPinState() : service.getCharacterPinState()
  )));
  ipcMain.handle(CHANNELS.COS_SET_CHARACTER_PINNED, withService((_event, id, pinned) => service.setCharacterPinned(id, pinned)));

  ipcMain.handle(CHANNELS.COS_GET_STATUS, withService(async (_event, options) => (
    options?.includeRootPaths === true ? service.getStatus({ includeRootPaths: true }) : service.getStatus()
  )));

  ipcMain.handle(CHANNELS.COS_SELECT_ROOT, withService(async (event) => {
    service.assertRootConfigAvailable();
    const options = { title: '选择 Cos 套图库根目录', properties: ['openDirectory'] };
    const ownerWindow = getDialogWindow(event);
    const result = await (ownerWindow ? dialog.showOpenDialog(ownerWindow, options) : dialog.showOpenDialog(options));
    if (result.canceled || !result.filePaths?.[0]) return service.getStatus();
    return service.addRoot(result.filePaths[0]);
  }));

  ipcMain.handle(CHANNELS.COS_REMOVE_ROOT, withService(async (_event, rootId) => (
    service.removeRoot(rootId)
  )));

  ipcMain.handle(CHANNELS.COS_REFRESH, withService(() => service.refresh()));

  ipcMain.handle(CHANNELS.COS_LIST_CHARACTERS, withService(async (_event, options) => (
    service.listCharacters(options)
  )));
  ipcMain.handle(CHANNELS.COS_LIST_LOOKS, withService(async (_event, options) => (
    service.listLooks(options)
  )));
  ipcMain.handle(CHANNELS.COS_LIST_COSERS, withService(async (_event, options) => (
    service.listCosers(options)
  )));
  ipcMain.handle(CHANNELS.COS_LIST_WORKS, withService(async (_event, options) => (
    service.listWorks(options)
  )));
  ipcMain.handle(CHANNELS.COS_LIST_STYLES, withService(async (_event, options) => (
    service.listStyles(options)
  )));
  ipcMain.handle(CHANNELS.COS_LIST_SETS, withService(async (_event, options) => (
    service.listSets(options)
  )));
  ipcMain.handle(CHANNELS.COS_LIST_SET_IDS, withService(async (_event, options) => service.listSetIds(options)));
  ipcMain.handle(CHANNELS.COS_LIST_RANDOM_SET_IDS, withService(async (_event, options) => (
    service.listRandomSetIds(options)
  )));
  ipcMain.handle(CHANNELS.COS_GET_SET_IMAGES, withService(async (_event, setId, options) => service.getSetImagesPage(setId, options)));
  ipcMain.handle(CHANNELS.COS_GET_SET, withService(async (_event, setId, options) => service.getSet(setId, options)));
  ipcMain.handle(CHANNELS.COS_TRASH_SET, withService((_event, request) => (
    service.trashSet(request?.setId, { locationId: request?.locationId }, {
      trashItem: albumPath => shell.trashItem(albumPath),
      favorites
    })
  )));
  ipcMain.handle(CHANNELS.COS_GET_MEDIA_THUMBNAIL, withService(async (event, mediaId, options) => {
    const imagePath = service.resolveMediaPath(mediaId);
    if (!imagePath) return null;
    return withThumbnailLease(event?.sender, imagePath, async (isCurrent) => {
      if (!await assertAllowedPath(imagePath) || !isCurrent()) return null;
      const defaultMaxEdge = Math.round((Number(thumbnailResolution()) || 600) * 1.5);
      const requested = Number(options?.maxEdge);
      const maxEdge = Number.isInteger(requested) && requested > 0
        ? Math.max(128, Math.min(defaultMaxEdge, requested)) : defaultMaxEdge;
      if (!options) return thumbnailService.generateThumbnail(imagePath, maxEdge, maxEdge);
      const priority = Number(options.priority) > 0 ? 1 : 0;
      return thumbnailService.generateThumbnail(imagePath, maxEdge, maxEdge, priority, options.mtimeMs, {
        size: options.size, retryUrl: options.retryUrl, ...(Number.isInteger(requested) && requested > 0 ? { maxEdge } : {})
      });
    });
  }));

  ipcMain.handle(CHANNELS.COS_GET_MEDIA_PATH, withService(async (_event, mediaId, options) => {
    const imagePath = service.resolveMediaPath(mediaId);
    if (!imagePath || !await assertAllowedPath(imagePath)) return null;
    if (!options?.withVersion) return imagePath;
    try {
      const { mtimeMs, size } = await fs.stat(imagePath);
      return { path: imagePath, mtimeMs, size };
    } catch {
      return null;
    }
  }));

  ipcMain.handle(CHANNELS.COS_SHOW_SET_IN_FOLDER, withService(async (_event, setId, options) => {
    const albumPath = await service.resolveSetAlbumPath(setId, { locationId: options?.locationId });
    if (!albumPath || !await assertAllowedPath(albumPath)) return { success: false, error: '套图所在磁盘当前不可用' };
    shell.showItemInFolder(albumPath);
    return { success: true };
  }));
}

module.exports = { registerCosLibraryIpcHandlers };
