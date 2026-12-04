/** @jest-environment node */

const path = require('path');
const { createFsMock } = require('../../helpers/fsMock');

const CHANNELS = require('../../../src/common/ipc-channels');

jest.mock('electron', () => {
  const { createElectronMocks } = require('../../helpers/electronMock');
  return createElectronMocks();
});

describe('FavoritesService', () => {
  const SOURCE_ID = 'src_22222222-2222-4222-8222-222222222222';
  let electron;
  let mockFs;
  let FavoritesService;
  let consoleErrorSpy;

  beforeEach(() => {
    jest.resetModules();
    electron = require('electron');
    electron.__resetWindows();
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockFs = createFsMock({
      '/mock': {
        userData: {}
      }
    });
    FavoritesService = require('../../../src/main/services/FavoritesService');
  });

  afterEach(() => {
    if (FavoritesService && typeof FavoritesService.stopFavoritesWatcher === 'function') {
      FavoritesService.stopFavoritesWatcher();
    }
    if (mockFs && typeof mockFs.restore === 'function') {
      mockFs.restore();
      mockFs = null;
    }
    if (consoleErrorSpy) {
      consoleErrorSpy.mockRestore();
      consoleErrorSpy = null;
    }
    jest.restoreAllMocks();
  });

  test('loadFavoritesInternal creates default file when missing', async () => {
    FavoritesService.registerIpcHandlers();

    const data = await electron.ipcMain.invoke(CHANNELS.LOAD_FAVORITES);

    expect(data).toMatchObject({
      folders: [],
      albums: [],
      images: [],
      collections: [],
      version: 1
    });
    expect(data).not.toHaveProperty('schemaVersion');

    const favoritesPath = path.join('/mock/userData', 'favorites.json');
    expect(() => require('fs').readFileSync(favoritesPath, 'utf8')).not.toThrow();
  });

  test('concurrent first loads and a save initialize favorites only once', async () => {
    const fs = require('fs');
    const rename = fs.rename;
    let releaseInitialization;
    const pendingInitialization = new Promise((resolve) => { releaseInitialization = resolve; });
    let signalInitialization;
    const initializationStarted = new Promise((resolve) => { signalInitialization = resolve; });
    const writtenVersions = [];
    jest.spyOn(fs, 'rename').mockImplementation((from, to, callback) => {
      const { version } = JSON.parse(fs.readFileSync(from, 'utf8'));
      writtenVersions.push(version);
      if (version === 1) {
        signalInitialization();
        pendingInitialization.then(() => rename(from, to, callback));
      } else {
        rename(from, to, callback);
      }
    });
    jest.isolateModules(() => {
      electron = require('electron');
      FavoritesService = require('../../../src/main/services/FavoritesService');
    });
    FavoritesService.registerIpcHandlers();

    const firstLoad = electron.ipcMain.invoke(CHANNELS.LOAD_FAVORITES);
    await initializationStarted;
    const secondLoad = electron.ipcMain.invoke(CHANNELS.LOAD_FAVORITES);
    const save = electron.ipcMain.invoke(CHANNELS.SAVE_FAVORITES, { images: [{ path: '/new.jpg' }] }, 1);
    await new Promise((resolve) => setImmediate(resolve));
    releaseInitialization();

    const [, , result] = await Promise.all([firstLoad, secondLoad, save]);
    expect(result).toMatchObject({ success: true, version: 2 });
    expect(writtenVersions).toEqual([1, 2]);
    const stored = await electron.ipcMain.invoke(CHANNELS.LOAD_FAVORITES);
    expect(stored).toMatchObject({ version: 2, images: [{ path: '/new.jpg' }] });
  });

  test('removes only matching image favorites after concurrent saves and broadcasts the new version', async () => {
    const folder = { path: '/new/trip', name: 'trip' };
    const album = { path: '/new/album', name: 'album' };
    const movedFavorite = {
      path: '/old/trip/deleted.jpg',
      sourceId: SOURCE_ID,
      relativePath: 'trip/deleted.jpg'
    };
    const legacyFavorite = { path: '/new/trip/./legacy.jpg' };
    const keep = { path: '/new/trip/keep.jpg' };
    const newest = { path: '/new/trip/new.jpg' };
    FavoritesService.registerIpcHandlers({
      sourceRootService: { listSourceRoots: async () => [{ sourceId: SOURCE_ID, rootPath: '/new' }] }
    });
    const windowStub = electron.BrowserWindow();

    await electron.ipcMain.invoke(CHANNELS.SAVE_FAVORITES, {
      folders: [folder], albums: [album], images: [movedFavorite, legacyFavorite, keep]
    }, 1);
    const save = electron.ipcMain.invoke(CHANNELS.SAVE_FAVORITES, {
      folders: [folder], albums: [album], images: [movedFavorite, legacyFavorite, keep, newest]
    }, 2);
    const fs = require('fs');
    fs.mkdirSync('/new/trip', { recursive: true });
    const paths = ['/new/trip/deleted.jpg', '/new/trip/legacy.jpg'];
    for (const photo of paths) fs.writeFileSync(photo, 'photo');
    const captures = await Promise.all(paths.map(async (photo) => (
      FavoritesService.captureTrashedImageFavorites(photo, await fs.promises.stat(photo))
    )));
    await save;
    for (const photo of paths) fs.unlinkSync(photo);
    await FavoritesService.removeTrashedImages(captures.flat());

    const expected = { folders: [folder], albums: [album], images: [keep, newest], version: 4 };
    expect(await electron.ipcMain.invoke(CHANNELS.LOAD_FAVORITES)).toMatchObject(expected);
    expect(windowStub.webContents.send).toHaveBeenLastCalledWith(
      CHANNELS.FAVORITES_UPDATED, expect.objectContaining({
        version: 4,
        images: [expect.objectContaining(keep), expect.objectContaining(newest)]
      })
    );
    windowStub.webContents.send.mockClear();
    await FavoritesService.removeTrashedImages(captures.flat());
    expect(windowStub.webContents.send).not.toHaveBeenCalled();
  });

  test('trash cleanup preserves a favorite whose fingerprint belongs to an older file at the same path', async () => {
    const fs = require('fs');
    const photo = '/mock/replaced.jpg';
    const record = { id: 'old-image', path: photo, size: 3 };
    const { captureFavoriteIdentity } = require('../../../src/main/services/FavoriteIdentity');
    fs.writeFileSync(photo, 'old');
    const identity = await captureFavoriteIdentity('images', record);
    expect(identity?.sha256).toBeTruthy();
    fs.unlinkSync(photo);
    fs.writeFileSync(photo, 'new');
    const old = { ...record, identity };
    const replacement = { ...record, id: 'new-image', identity: await captureFavoriteIdentity('images', record) };
    fs.writeFileSync('/mock/userData/favorites.json', JSON.stringify({ images: [old, replacement], version: 5 }));

    FavoritesService.registerIpcHandlers();
    const capture = await FavoritesService.captureTrashedImageFavorites(photo, await fs.promises.stat(photo));
    fs.unlinkSync(photo);
    await FavoritesService.removeTrashedImages(capture);
    expect((await electron.ipcMain.invoke(CHANNELS.LOAD_FAVORITES)).images).toEqual([old]);
  });

  test('saving removal of one Cos set does not restore it from another set at the same path', async () => {
    const fs = require('fs');
    const old = { id: 'old', cosSetId: 'set-1', path: '/mock/cos' };
    const replacement = { id: 'new', cosSetId: 'set-2', path: old.path };
    const original = { folders: [], albums: [old, replacement], version: 3 };
    fs.writeFileSync('/mock/userData/favorites.json', JSON.stringify(original));
    FavoritesService.registerIpcHandlers();

    const saved = await electron.ipcMain.invoke(CHANNELS.SAVE_FAVORITES, { ...original, albums: [old] }, 3);
    expect(saved.data.albums).toEqual([old]);
  });

  test('saving favorites bumps version and broadcasts updates', async () => {
    const fs = require('fs');
    const favoritesPath = path.join('/mock/userData', 'favorites.json');
    const initialData = {
      albums: ['a'],
      images: [],
      collections: [],
      version: 2,
      lastModified: Date.now()
    };

    fs.writeFileSync(favoritesPath, JSON.stringify(initialData, null, 2));

    const windowStub = electron.BrowserWindow();
    windowStub.webContents.isDestroyed.mockReturnValue(false);

    FavoritesService.registerIpcHandlers();

    const payload = {
      albums: ['b'],
      images: [],
      collections: []
    };

    const result = await electron.ipcMain.invoke(
      CHANNELS.SAVE_FAVORITES,
      payload,
      initialData.version
    );

    expect(result.success).toBe(true);
    expect(result.version).toBe(initialData.version + 1);

    const stored = JSON.parse(fs.readFileSync(favoritesPath, 'utf8'));
    expect(stored.version).toBe(initialData.version + 1);
    expect(stored.albums).toEqual(['b']);

    expect(windowStub.webContents.send).toHaveBeenCalledWith(
      CHANNELS.FAVORITES_UPDATED,
      expect.objectContaining({ version: initialData.version + 1 })
    );
  });

  test('loads locator favorites against the current SourceRoot path', async () => {
    const fs = require('fs');
    const favoritesPath = path.join('/mock/userData', 'favorites.json');
    fs.writeFileSync(favoritesPath, JSON.stringify({
      folders: [],
      albums: [{
        id: 'album_1',
        path: '/Volumes/Old/album',
        sourceId: SOURCE_ID,
        relativePath: 'album'
      }],
      images: [],
      collections: [],
      version: 3
    }));

    const sourceRootService = {
      listSourceRoots: jest.fn().mockResolvedValue([{
        sourceId: SOURCE_ID,
        rootPath: '/Volumes/NewCollection',
        label: 'Collection'
      }])
    };
    FavoritesService.registerIpcHandlers({ sourceRootService });

    const data = await electron.ipcMain.invoke(CHANNELS.LOAD_FAVORITES);

    expect(data.albums[0]).toMatchObject({
      path: '/Volumes/NewCollection/album',
      sourceId: SOURCE_ID,
      relativePath: 'album'
    });
  });

  test('attaches SourceRoot locators before saving favorites', async () => {
    const fs = require('fs');
    const favoritesPath = path.join('/mock/userData', 'favorites.json');
    fs.writeFileSync(favoritesPath, JSON.stringify({
      folders: [],
      albums: [],
      images: [],
      collections: [],
      version: 4
    }));

    const sourceRootService = {
      listSourceRoots: jest.fn().mockResolvedValue([{
        sourceId: SOURCE_ID,
        rootPath: '/Volumes/NewCollection',
        label: 'Collection'
      }])
    };
    FavoritesService.registerIpcHandlers({ sourceRootService });

    const result = await electron.ipcMain.invoke(
      CHANNELS.SAVE_FAVORITES,
      {
        folders: [],
        albums: [],
        images: [{ id: 'image_1', path: '/Volumes/NewCollection/album/a.jpg' }],
        collections: [],
        version: 4
      },
      4
    );

    expect(result.success).toBe(true);
    const stored = JSON.parse(fs.readFileSync(favoritesPath, 'utf8'));
    expect(stored.images[0]).toMatchObject({
      path: '/Volumes/NewCollection/album/a.jpg',
      sourceId: SOURCE_ID,
      relativePath: 'album/a.jpg'
    });
  });

  test('preserves a Cos album locator without a registered SourceRoot', async () => {
    const fs = require('fs');
    const favoritesPath = path.join('/mock/userData', 'favorites.json');
    FavoritesService.registerIpcHandlers({
      sourceRootService: { listSourceRoots: async () => [] }
    });
    const initial = await electron.ipcMain.invoke(CHANNELS.LOAD_FAVORITES);
    const album = { id: 'cos-album', kind: 'photoSet', path: '/cos/album', cosSetId: 'cos-set-1' };

    const result = await electron.ipcMain.invoke(
      CHANNELS.SAVE_FAVORITES, { ...initial, albums: [album] }, initial.version
    );

    expect(result.success).toBe(true);
    expect(JSON.parse(fs.readFileSync(favoritesPath, 'utf8')).albums).toEqual([album]);
    expect((await electron.ipcMain.invoke(CHANNELS.LOAD_FAVORITES)).albums).toEqual([album]);
  });

  test('a renderer whole-list save preserves main-owned identity and the original path evidence', async () => {
    const fs = require('fs');
    const storage = '/mock/userData/favorites.json';
    const identity = { schemaVersion: 1, type: 'file', location: { path: '/old/trip/deleted.jpg' } };
    const image = {
      id: 'image_legacy', addedAt: 123, path: '/old/trip/deleted.jpg',
      sourceId: SOURCE_ID, relativePath: 'trip/deleted.jpg', identity
    };
    fs.writeFileSync(storage, JSON.stringify({ images: [image], collections: ['existing'], version: 2 }));
    FavoritesService.registerIpcHandlers({
      sourceRootService: { listSourceRoots: async () => [{ sourceId: SOURCE_ID, rootPath: '/new' }] }
    });
    const snapshot = await electron.ipcMain.invoke(CHANNELS.LOAD_FAVORITES);
    expect(snapshot.images[0].path).toBe('/new/trip/deleted.jpg');
    delete snapshot.images[0].identity;

    expect(await electron.ipcMain.invoke(CHANNELS.SAVE_FAVORITES, snapshot, 2))
      .toMatchObject({ success: true, version: 3 });
    expect(JSON.parse(fs.readFileSync(storage, 'utf8'))).toMatchObject({
      images: [image], collections: ['existing']
    });
  });

  test('saving favorites rejects on version conflict', async () => {
    const fs = require('fs');
    const favoritesPath = path.join('/mock/userData', 'favorites.json');
    const storedData = {
      albums: [],
      images: [],
      collections: [],
      version: 10,
      lastModified: Date.now()
    };
    fs.writeFileSync(favoritesPath, JSON.stringify(storedData, null, 2));

    FavoritesService.registerIpcHandlers();

    const result = await electron.ipcMain.invoke(
      CHANNELS.SAVE_FAVORITES,
      { albums: ['x'], images: [], collections: [] },
      storedData.version - 1
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('版本冲突');
    expect(result.currentVersion).toBe(storedData.version);
  });

  test('saving favorites handles serialization errors gracefully', async () => {
    FavoritesService.registerIpcHandlers();

    const payload = { albums: [], images: [], collections: [] };
    payload.self = payload;

    const result = await electron.ipcMain.invoke(
      CHANNELS.SAVE_FAVORITES,
      payload,
      undefined
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('circular');
  });

  test('favorites watcher publishes external restores after newer saves', async () => {
    const fs = require('fs');
    const favoritesPath = path.join('/mock/userData', 'favorites.json');

    fs.writeFileSync(
      favoritesPath,
      JSON.stringify({
        albums: [],
        images: [],
        collections: [],
        version: 7,
        lastModified: Date.now()
      })
    );

    const windowStub = electron.BrowserWindow();
    windowStub.webContents.isDestroyed.mockReturnValue(false);

    let watchHandler;
    const watcherClose = jest.fn();
    jest
      .spyOn(fs, 'watch')
      .mockImplementation((pathArg, handler) => {
        watchHandler = handler;
        return { close: watcherClose };
      });

    FavoritesService.registerIpcHandlers();
    await FavoritesService.startFavoritesWatcher();

    expect(electron.BrowserWindow.getAllWindows()).toHaveLength(1);
    const save = await electron.ipcMain.invoke(CHANNELS.SAVE_FAVORITES, { albums: [] }, 7);
    expect(save.data).toMatchObject({ version: 8, broadcastSeq: 1 });

    fs.writeFileSync(
      favoritesPath,
      JSON.stringify({
        albums: ['fresh'],
        images: [],
        collections: [],
        version: 2,
        lastModified: Date.now()
      })
    );

    expect(typeof watchHandler).toBe('function');
    watchHandler('rename', 'favorites.json');
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(windowStub.webContents.send).toHaveBeenCalledWith(
      CHANNELS.FAVORITES_UPDATED,
      expect.objectContaining({ albums: ['fresh'], version: 2, broadcastSeq: 2 })
    );

    const reload = await electron.ipcMain.invoke(CHANNELS.LOAD_FAVORITES);
    expect(reload).toMatchObject({ broadcastSeq: 2, version: 2 });
    const next = await electron.ipcMain.invoke(CHANNELS.SAVE_FAVORITES, { ...reload, albums: [] }, reload.version);
    expect(next.data).toMatchObject({ broadcastSeq: 3, version: 3 });
    expect(JSON.parse(fs.readFileSync(favoritesPath, 'utf8'))).not.toHaveProperty('broadcastSeq');

    FavoritesService.stopFavoritesWatcher();
    expect(watcherClose).toHaveBeenCalled();
  });

  test('serializes concurrent saves so conflicting writes cannot both succeed', async () => {
    const fs = require('fs');
    const favoritesPath = path.join('/mock/userData', 'favorites.json');
    fs.writeFileSync(favoritesPath, JSON.stringify({
      folders: [],
      albums: [],
      images: [],
      collections: [],
      version: 1,
      lastModified: Date.now()
    }));

    FavoritesService.registerIpcHandlers();

    const [first, second] = await Promise.all([
      electron.ipcMain.invoke(CHANNELS.SAVE_FAVORITES, { folders: [], albums: [{ path: '/a' }], images: [], collections: [] }, 1),
      electron.ipcMain.invoke(CHANNELS.SAVE_FAVORITES, { folders: [], albums: [{ path: '/b' }], images: [], collections: [] }, 1)
    ]);

    expect(first.success).toBe(true);
    expect(first.version).toBe(2);
    expect(second.success).toBe(false);
    expect(second.conflict).toBe(true);
    expect(second.currentVersion).toBe(2);

    const stored = JSON.parse(fs.readFileSync(favoritesPath, 'utf8'));
    expect(stored.albums).toEqual([{ path: '/a' }]);
  });
});
