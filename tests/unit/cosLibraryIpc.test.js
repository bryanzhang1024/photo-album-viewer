/** @jest-environment node */

const CHANNELS = require('../../src/common/ipc-channels');
const { registerCosLibraryIpcHandlers } = require('../../src/main/services/CosLibraryIpc');
const { CosLibraryService } = require('../../src/main/services/CosLibraryService');
const { setupMainProcess } = require('../helpers/mainProcessHarness');

function createIpcMain() {
  const handlers = new Map();
  return {
    handlers,
    handle: jest.fn((channel, handler) => handlers.set(channel, handler))
  };
}

describe('CosLibraryIpc', () => {
  test('accepts only set and location IDs and emits deletion updates on both channels', async () => {
    const ipcMain = createIpcMain();
    const shell = { trashItem: jest.fn() };
    const favorites = {};
    const broadcast = jest.fn();
    const service = { initialized: true, subscribe: jest.fn(), trashSet: jest.fn() };
    registerCosLibraryIpcHandlers({ ipcMain, service, shell, favorites, broadcast });

    const request = { setId: 'CS-one', locationId: 'location:one', path: '/untrusted', exclude: false };
    await ipcMain.handlers.get(CHANNELS.COS_TRASH_SET)(null, request);
    const [[id, options, dependencies]] = service.trashSet.mock.calls;
    expect(id).toBe(request.setId);
    expect(options).toEqual({ locationId: request.locationId });
    expect(dependencies.favorites).toBe(favorites);
    expect(shell.trashItem).not.toHaveBeenCalled();
    await dependencies.trashItem('/service-resolved');
    expect(shell.trashItem).toHaveBeenCalledWith('/service-resolved');

    const [[publish]] = service.subscribe.mock.calls;
    const payload = { setId: id, removedSetId: id, locationId: request.locationId, trashed: true };
    publish({ type: 'set', payload });
    publish({ type: 'status', payload });
    expect(broadcast).toHaveBeenCalledWith(CHANNELS.COS_SET_UPDATED, payload);
    expect(broadcast).toHaveBeenCalledWith(CHANNELS.COS_LIBRARY_UPDATED, { ...payload, type: 'index-ready' });
  });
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

  test.each([
    [CHANNELS.COS_LIST_WORKS, 'listWorks', 'work:初音', '初音'],
    [CHANNELS.COS_LIST_STYLES, 'listStyles', 'style:maid', '女仆']
  ])('passes pagination options and returns the catalog revision for %s', async (channel, method, id, name) => {
    const ipcMain = createIpcMain();
    const service = new CosLibraryService({ configPath: '/unused/config.json', cachePath: '/unused/cache.json' });
    service.initialized = true;
    service.revision = 7;
    const page = { items: [{ id, name }], total: 3 };
    const list = jest.spyOn(service.catalog, method).mockReturnValue(page);
    registerCosLibraryIpcHandlers({ ipcMain, service });

    const options = { query: name, limit: 1, offset: 2, sortBy: 'name', sortDirection: 'asc' };
    await expect(ipcMain.handlers.get(channel)(null, options)).resolves.toEqual({ ...page, snapshotRevision: 7 });
    expect(list).toHaveBeenCalledWith(options);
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
      getMainWindow: jest.fn()
    });

    const characters = await ipcMain.handlers.get(CHANNELS.COS_LIST_CHARACTERS)(null, { query: '初音' });
    const thumbnail = await ipcMain.handlers.get(CHANNELS.COS_GET_MEDIA_THUMBNAIL)(null, 'media:one');

    expect(characters).toEqual({ items: [], total: 0 });
    expect(service.listCharacters).toHaveBeenCalledWith({ query: '初音' });
    expect(service.resolveMediaPath).toHaveBeenCalledWith('media:one');
    expect(thumbnailService.generateThumbnail).toHaveBeenCalledWith('/library/set/01.jpg', 900, 900);
    expect(thumbnail).toBe('thumbnail-protocol://cover.webp');
  });

  test('attaches the root picker to the requesting window', async () => {
    const ipcMain = createIpcMain();
    const sender = { id: 2 };
    const requestingWindow = { id: 'secondary' };
    const getDialogWindow = jest.fn(() => requestingWindow);
    const showOpenDialog = jest.fn().mockResolvedValue({ canceled: false, filePaths: ['/library'] });
    const service = {
      initialized: true,
      assertRootConfigAvailable: jest.fn(),
      addRoot: jest.fn().mockResolvedValue({ state: 'ready' })
    };
    registerCosLibraryIpcHandlers({ ipcMain, service, dialog: { showOpenDialog }, getDialogWindow });

    await expect(ipcMain.handlers.get(CHANNELS.COS_SELECT_ROOT)({ sender })).resolves.toEqual({ state: 'ready' });
    expect(getDialogWindow).toHaveBeenCalledWith({ sender });
    expect(showOpenDialog).toHaveBeenCalledWith(requestingWindow, expect.objectContaining({ properties: ['openDirectory'] }));
    expect(service.addRoot).toHaveBeenCalledWith('/library');
  });

  test('broadcasts set, people, characters and index completion as distinct events', () => {
    const ipcMain = createIpcMain();
    const service = new CosLibraryService({ configPath: '/unused/config.json', cachePath: '/unused/cache.json' });
    const broadcast = jest.fn();
    registerCosLibraryIpcHandlers({ ipcMain, service, broadcast });
    const set = { setId: 'stable', locationId: 'physical', revision: 5 };
    const person = { likedIds: ['one'] };
    const characters = { pinnedIds: ['character:初音未来'], revision: 1, loaded: true, error: null };
    service.publish('set', set);
    service.publish('people', person);
    service.publish('characters', characters);
    service.publish('status', { refreshing: false });
    expect(broadcast.mock.calls).toEqual([
      [CHANNELS.COS_SET_UPDATED, set],
      [CHANNELS.COS_PERSON_STATE_UPDATED, person],
      [CHANNELS.COS_CHARACTER_PIN_STATE_UPDATED, characters],
      [CHANNELS.COS_LIBRARY_UPDATED, { refreshing: false, type: 'index-ready' }]
    ]);
  });

  test('derived cover reads use the same authorization as the album', async () => {
    const ipcMain = createIpcMain();
    const service = { initialized: true, resolveMediaPath: () => '/library/private.jpg' };
    const thumbnailService = { generateThumbnail: jest.fn() };
    const assertAllowedPath = jest.fn().mockResolvedValue(false);
    registerCosLibraryIpcHandlers({ ipcMain, service, thumbnailService, assertAllowedPath });
    await expect(ipcMain.handlers.get(CHANNELS.COS_GET_MEDIA_THUMBNAIL)(null, 'cover')).resolves.toBeNull();
    await expect(ipcMain.handlers.get(CHANNELS.COS_GET_MEDIA_PATH)(null, 'cover', { withVersion: true })).resolves.toBeNull();
    expect(assertAllowedPath).toHaveBeenCalledWith('/library/private.jpg');
    expect(thumbnailService.generateThumbnail).not.toHaveBeenCalled();
  });

  test('does not pick or approve directories while the Cos roots file is damaged', async () => {
    const ipcMain = createIpcMain();
    const service = new CosLibraryService({
      configPath: '/unused/config.json',
      cachePath: '/unused/cache.json',
      fs: { readFile: jest.fn().mockResolvedValue('{broken') }
    });
    const showOpenDialog = jest.fn().mockResolvedValue({ canceled: true });
    const registerApprovedRoot = jest.fn();
    registerCosLibraryIpcHandlers({
      ipcMain, service, dialog: { showOpenDialog }, registerApprovedRoot, getMainWindow: jest.fn()
    });

    await expect(ipcMain.handlers.get(CHANNELS.COS_SELECT_ROOT)()).rejects.toThrow('原文件已保留');
    expect(showOpenDialog).not.toHaveBeenCalled();
    expect(registerApprovedRoot).not.toHaveBeenCalled();
  });

  test('reveals the set album in Finder', async () => {
    const ipcMain = createIpcMain();
    const shell = { showItemInFolder: jest.fn() };
    const service = {
      initialize: jest.fn().mockResolvedValue(),
      resolveSetAlbumPath: jest.fn(() => '/library/set')
    };

    registerCosLibraryIpcHandlers({
      ipcMain,
      service,
      dialog: { showOpenDialog: jest.fn() },
      shell,
      thumbnailService: { generateThumbnail: jest.fn() },
      registerApprovedRoot: jest.fn(),
      getMainWindow: jest.fn()
    });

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

test('person state IPC explicitly reloads person files without asking the index to refresh', async () => {
  const ipcMain = createIpcMain();
  const service = {
    initialized: true,
    reloadPersonState: jest.fn(async () => ({ likedIds: ['person:recovered'], personalError: null })),
    getPersonState: jest.fn(),
    refresh: jest.fn()
  };
  registerCosLibraryIpcHandlers({ ipcMain, service });

  await expect(ipcMain.handlers.get(CHANNELS.COS_GET_PERSON_STATE)(null, { reload: true }))
    .resolves.toEqual({ likedIds: ['person:recovered'], personalError: null });
  expect(service.reloadPersonState).toHaveBeenCalledTimes(1);
  expect(service.getPersonState).not.toHaveBeenCalled();
  expect(service.refresh).not.toHaveBeenCalled();
});

test('the main process wires the live Cos IPC adapter', () => {
  const { electron } = setupMainProcess();
  expect(electron.ipcMain._handlers.has(CHANNELS.COS_GET_STATUS)).toBe(true);
  expect(electron.ipcMain._handlers.has(CHANNELS.COS_LIST_SETS)).toBe(true);
  expect(electron.ipcMain._handlers.has(CHANNELS.COS_SHOW_SET_IN_FOLDER)).toBe(true);
});

test('角色置顶 IPC 区分读取、就地重试和写入，不刷新图库', async () => {
  const ipcMain = createIpcMain();
  const state = { pinnedIds: [], revision: 1, loaded: true, error: null };
  const service = {
    initialized: true,
    getCharacterPinState: jest.fn(() => state),
    reloadCharacterPinState: jest.fn(async () => ({ ...state, revision: 2 })),
    setCharacterPinned: jest.fn(async id => ({ ...state, pinnedIds: [id], revision: 3 })),
    refresh: jest.fn()
  };
  registerCosLibraryIpcHandlers({ ipcMain, service });
  const get = ipcMain.handlers.get(CHANNELS.COS_GET_CHARACTER_PIN_STATE);
  const set = ipcMain.handlers.get(CHANNELS.COS_SET_CHARACTER_PINNED);
  await expect(get(null, { reload: 'true' })).resolves.toEqual(state);
  await expect(get(null, { reload: true })).resolves.toMatchObject({ revision: 2 });
  await expect(set(null, 'character:初音未来', true)).resolves.toMatchObject({ pinnedIds: ['character:初音未来'] });
  expect(service.setCharacterPinned).toHaveBeenCalledWith('character:初音未来', true);
  expect(service.refresh).not.toHaveBeenCalled();
});
