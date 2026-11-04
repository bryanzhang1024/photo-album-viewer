/** @jest-environment node */

const CHANNELS = require('../../src/common/ipc-channels');
const { registerCosLibraryIpcHandlers } = require('../../src/main/services/CosLibraryIpc');
const { CosLibraryService } = require('../../src/main/services/CosLibraryService');

function createIpcMain() {
  const handlers = new Map();
  return {
    handlers,
    handle: jest.fn((channel, handler) => handlers.set(channel, handler))
  };
}

describe('CosLibraryIpc', () => {
  test('serves full random candidate ids with the same semantic filters', async () => {
    const ipcMain = createIpcMain();
    const service = new CosLibraryService({ configPath: '/unused/config.json', cachePath: '/unused/cache.json' });
    service.initialized = true;
    const query = jest.spyOn(service.catalog, 'listRandomSetIds').mockReturnValue(['beyond-page-200']);
    registerCosLibraryIpcHandlers({ ipcMain, service });
    const options = { viewKind: 'sets', coserId: 'coser:Alice', theme: '海边', query: '写真' };
    await expect(ipcMain.handlers.get(CHANNELS.COS_LIST_RANDOM_SET_IDS)(null, options)).resolves.toEqual(['beyond-page-200']);
    expect(query).toHaveBeenCalledWith(options);
  });

  test('serves ready covers independently without rebuilding whole-library status for each image', async () => {
    const ipcMain = createIpcMain();
    const service = new CosLibraryService({ configPath: '/unused/config.json', cachePath: '/unused/cache.json' });
    service.initialized = true;
    service.catalog.mediaPaths.set('media:slow', '/library/slow.jpg');
    service.catalog.mediaPaths.set('media:fast', '/library/fast.jpg');
    const facets = jest.spyOn(service.catalog, 'getFacets');
    let finishSlow;
    const slow = new Promise(resolve => { finishSlow = resolve; });
    const thumbnailService = {
      generateThumbnail: jest.fn(imagePath => imagePath.endsWith('slow.jpg')
        ? slow : Promise.resolve('thumbnail-protocol://fast.webp'))
    };
    registerCosLibraryIpcHandlers({ ipcMain, service, thumbnailService });
    const handler = ipcMain.handlers.get(CHANNELS.COS_GET_MEDIA_THUMBNAIL);
    const slowRequest = handler(null, 'media:slow');
    const fastRequest = handler(null, 'media:fast');
    await expect(fastRequest).resolves.toBe('thumbnail-protocol://fast.webp');
    finishSlow('thumbnail-protocol://slow.webp');
    await expect(slowRequest).resolves.toBe('thumbnail-protocol://slow.webp');
    expect(facets).not.toHaveBeenCalled();
  });

  test('still waits for an in-progress initial refresh before resolving media', async () => {
    const ipcMain = createIpcMain();
    let finishInitialization;
    const initializing = new Promise(resolve => { finishInitialization = resolve; });
    const service = {
      initialized: true,
      initializing,
      initialize: jest.fn(() => initializing),
      resolveMediaPath: jest.fn(() => '/library/01.jpg')
    };
    const thumbnailService = { generateThumbnail: jest.fn().mockResolvedValue('thumbnail-protocol://cover.webp') };
    registerCosLibraryIpcHandlers({ ipcMain, service, thumbnailService });
    const request = ipcMain.handlers.get(CHANNELS.COS_GET_MEDIA_THUMBNAIL)(null, 'media:one');
    expect(service.resolveMediaPath).not.toHaveBeenCalled();
    finishInitialization();
    await expect(request).resolves.toBe('thumbnail-protocol://cover.webp');
  });

  test('registers read-only query handlers and resolves thumbnails by media id', async () => {
    const ipcMain = createIpcMain();
    const service = {
      initialize: jest.fn().mockResolvedValue(),
      getStatus: jest.fn(() => ({ state: 'ready' })),
      listCharacters: jest.fn(() => ({ items: [], total: 0 })),
      listLooks: jest.fn(() => ({ items: [], total: 0 })),
      listCosers: jest.fn(() => ({ items: [], total: 0 })),
      listSets: jest.fn(() => ({ items: [], total: 0 })),
      getSet: jest.fn(() => null),
      resolveMediaPath: jest.fn(() => '/library/set/01.jpg')
    };
    const thumbnailService = { generateThumbnail: jest.fn().mockResolvedValue('thumbnail-protocol://cover.webp') };

    registerCosLibraryIpcHandlers({
      ipcMain,
      service,
      dialog: { showOpenDialog: jest.fn() },
      shell: { showItemInFolder: jest.fn() },
      thumbnailService,
      registerApprovedRoot: jest.fn(),
      getMainWindow: jest.fn(),
      openPictureView: jest.fn()
    });

    const characters = await ipcMain.handlers.get(CHANNELS.COS_LIST_CHARACTERS)(null, { query: '初音' });
    const thumbnail = await ipcMain.handlers.get(CHANNELS.COS_GET_MEDIA_THUMBNAIL)(null, 'media:one');

    expect(characters).toEqual({ items: [], total: 0 });
    expect(service.listCharacters).toHaveBeenCalledWith({ query: '初音' });
    expect(service.resolveMediaPath).toHaveBeenCalledWith('media:one');
    expect(thumbnailService.generateThumbnail).toHaveBeenCalledWith('/library/set/01.jpg', 600, 900);
    expect(thumbnail).toBe('thumbnail-protocol://cover.webp');
  });

  test('selects roots in the main process and reports refresh progress', async () => {
    const ipcMain = createIpcMain();
    const sender = { isDestroyed: jest.fn(() => false), send: jest.fn() };
    const service = {
      initialize: jest.fn().mockResolvedValue(),
      addRoot: jest.fn(async (_rootPath, { onProgress }) => {
        onProgress({ processed: 1, total: 2 });
        return { state: 'ready' };
      }),
      refresh: jest.fn(async ({ onProgress }) => {
        onProgress({ processed: 1, total: 2 });
        return { state: 'ready', ok: true };
      })
    };
    const registerApprovedRoot = jest.fn().mockResolvedValue(true);

    registerCosLibraryIpcHandlers({
      ipcMain,
      service,
      dialog: { showOpenDialog: jest.fn().mockResolvedValue({ canceled: false, filePaths: ['/library'] }) },
      shell: { showItemInFolder: jest.fn() },
      thumbnailService: { generateThumbnail: jest.fn() },
      registerApprovedRoot,
      getMainWindow: jest.fn(),
      openPictureView: jest.fn()
    });

    await expect(ipcMain.handlers.get(CHANNELS.COS_SELECT_ROOT)({ sender })).resolves.toEqual({ state: 'ready' });
    expect(registerApprovedRoot).toHaveBeenCalledWith('/library');
    expect(service.addRoot).toHaveBeenCalledWith('/library', { onProgress: expect.any(Function) });
    expect(sender.send).toHaveBeenCalledWith(CHANNELS.COS_INDEX_PROGRESS, { processed: 1, total: 2 });

    sender.send.mockClear();
    await ipcMain.handlers.get(CHANNELS.COS_REFRESH)({ sender });
    expect(sender.send).toHaveBeenCalledWith(CHANNELS.COS_INDEX_PROGRESS, { processed: 1, total: 2 });
  });

  test('opens the first set image in PictureView and keeps Finder as a separate action', async () => {
    const ipcMain = createIpcMain();
    const openPictureView = jest.fn().mockResolvedValue();
    const shell = { showItemInFolder: jest.fn() };
    const service = {
      initialize: jest.fn().mockResolvedValue(),
      listSetMedia: jest.fn(() => ({ items: [{ id: 'media:first' }] })),
      resolveMediaPath: jest.fn(() => '/library/set/01.jpg'),
      resolveSetAlbumPath: jest.fn(() => '/library/set')
    };

    registerCosLibraryIpcHandlers({
      ipcMain,
      service,
      dialog: { showOpenDialog: jest.fn() },
      shell,
      thumbnailService: { generateThumbnail: jest.fn() },
      registerApprovedRoot: jest.fn(),
      getMainWindow: jest.fn(),
      openPictureView
    });

    await expect(ipcMain.handlers.get(CHANNELS.COS_OPEN_IN_PICTUREVIEW)(null, 'set-one'))
      .resolves.toEqual({ success: true });
    expect(openPictureView).toHaveBeenCalledWith('/library/set/01.jpg');

    await expect(ipcMain.handlers.get(CHANNELS.COS_SHOW_SET_IN_FOLDER)(null, 'set-one'))
      .resolves.toEqual({ success: true });
    expect(shell.showItemInFolder).toHaveBeenCalledWith('/library/set');
  });
  test('serves the collection media page by ID rather than a renderer supplied directory', async () => {
    const ipcMain = createIpcMain();
    const service = { initialize: jest.fn(), getSetImagesPage: jest.fn().mockResolvedValue({success:true,totalCount:2}) };
    registerCosLibraryIpcHandlers({ ipcMain, service });
    const handler = ipcMain.handlers.get(CHANNELS.COS_GET_SET_IMAGES);
    expect(typeof handler).toBe('function');
    expect(await handler(null, 'set-one', {limit:1})).toMatchObject({totalCount:2});
    expect(service.getSetImagesPage).toHaveBeenCalledWith('set-one',{limit:1});
  });

});

test('person preference IPC uses the library service and broadcasts the saved state', async () => {
  const ipcMain = createIpcMain(); const service = { initialized: true, getPersonState: jest.fn(() => ({ likedIds: ['person:a'] })), setPersonLiked: jest.fn(async () => ({ likedIds: [] })) };
  registerCosLibraryIpcHandlers({ ipcMain, service });
  expect(typeof ipcMain.handlers.get('cos-get-person-state')).toBe('function');
  expect(await ipcMain.handlers.get('cos-get-person-state')(null)).toEqual({ likedIds: ['person:a'] });
  expect(await ipcMain.handlers.get('cos-set-person-liked')(null, 'person:a', false)).toEqual({ likedIds: [] });
  expect(service.setPersonLiked).toHaveBeenCalledWith('person:a', false);
});
