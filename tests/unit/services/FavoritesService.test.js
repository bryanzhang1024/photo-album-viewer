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

  test('concurrent first loads and a save without a fingerprint initialize favorites only once', async () => {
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

    const [snapshot, anotherSnapshot, blindSave] = await Promise.all([firstLoad, secondLoad, save]);
    expect(anotherSnapshot.contentRevision).toBe(snapshot.contentRevision);
    expect(blindSave).toMatchObject({ success: false, conflict: true, currentVersion: 1 });
    const result = await electron.ipcMain.invoke(CHANNELS.SAVE_FAVORITES, {
      ...snapshot, images: [{ path: '/new.jpg' }]
    }, 1);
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

    const snapshot = await electron.ipcMain.invoke(CHANNELS.LOAD_FAVORITES);
    const initialSave = await electron.ipcMain.invoke(CHANNELS.SAVE_FAVORITES, {
      ...snapshot, folders: [folder], albums: [album], images: [movedFavorite, legacyFavorite, keep]
    }, 1);
    const save = electron.ipcMain.invoke(CHANNELS.SAVE_FAVORITES, {
      ...initialSave.data, folders: [folder], albums: [album], images: [movedFavorite, legacyFavorite, keep, newest]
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

  test('cleans captured set favorites in one transaction, preserving neighbors, aliases, and later repairs', async () => {
    const fs = require('fs');
    const root = '/mock/library';
    const albumPath = path.join(root, 'set');
    const sibling = path.join(root, 'set-other');
    const outside = path.join(sibling, 'photo.jpg');
    fs.mkdirSync(path.join(albumPath, 'nested'), { recursive: true });
    fs.mkdirSync(sibling);
    fs.writeFileSync(outside, 'photo');
    fs.writeFileSync(path.join(albumPath, 'nested/photo.jpg'), 'photo');
    fs.symlinkSync(sibling, path.join(albumPath, 'shortcut'));
    const folder = { id: 'set-folder', path: albumPath };
    const album = { id: 'set-album', path: albumPath, name: 'same presentation name', cosSetId: 'CS-set' };
    const staleAlbum = { ...album, id: 'stale-album', cosSetId: 'CS-other' };
    const oldLocator = {
      id: 'legacy',
      path: '/old/set/nested/photo.jpg',
      relativePath: 'set/nested/photo.jpg',
      sourceId: SOURCE_ID
    };
    const otherAlbum = { id: 'other-album', path: sibling, name: 'same presentation name' };
    const neighbor = { id: 'neighbor', path: outside };
    const shortcut = { id: 'shortcut', path: path.join(albumPath, 'shortcut/photo.jpg') };
    const repairable = { id: 'repairable', path: path.join(albumPath, 'nested/photo.jpg') };
    const repaired = { ...repairable, path: outside };
    const favoritesPath = '/mock/userData/favorites.json';
    const originals = {
      version: 7, folders: [folder], albums: [album, staleAlbum, otherAlbum], images: [oldLocator, repairable, neighbor, shortcut]
    };
    fs.writeFileSync(favoritesPath, JSON.stringify(originals));
    FavoritesService.registerIpcHandlers({
      sourceRootService: { listSourceRoots: async () => [{ sourceId: SOURCE_ID, rootPath: root }] }
    });
    const windowStub = electron.BrowserWindow();

    const captured = await FavoritesService.captureTrashedSetFavorites(
      albumPath, await fs.promises.lstat(albumPath), { setId: 'CS-set' }
    );
    expect(captured.map(({ item }) => item.id)).toEqual(['set-folder', 'set-album', 'legacy', 'repairable']);
    const anotherImage = { id: 'another-image', path: path.join(albumPath, 'nested/photo.jpg') };
    fs.writeFileSync(favoritesPath, JSON.stringify({ ...originals, version: 8, images: [oldLocator, repaired, neighbor, shortcut, anotherImage] }));
    fs.renameSync(albumPath, '/mock/simulated-trash');
    await FavoritesService.removeTrashedSetFavorites(captured);

    expect(JSON.parse(fs.readFileSync(favoritesPath, 'utf8'))).toMatchObject({
      version: 9, folders: [], albums: [staleAlbum, otherAlbum], images: [repaired, neighbor, shortcut, anotherImage]
    });
    expect(windowStub.webContents.send).toHaveBeenCalledTimes(1);
    expect(windowStub.webContents.send).toHaveBeenCalledWith(CHANNELS.FAVORITES_UPDATED,
      expect.objectContaining({ version: 9 }));
    await FavoritesService.removeTrashedSetFavorites(captured);
    expect(windowStub.webContents.send).toHaveBeenCalledTimes(1);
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

  test('rebinding a moved image keeps its favorite ID and never restores a removed or externally repaired record', async () => {
    const fs = require('fs');
    const oldPath = '/mock/original/a.jpg';
    const newPath = '/mock/target/a (2).jpg';
    fs.mkdirSync('/mock/original');
    fs.mkdirSync('/mock/target');
    fs.writeFileSync(oldPath, 'original');
    const original = { id: 'original', path: oldPath, size: 8 };
    const removed = { ...original, id: 'removed' };
    const repaired = { ...original, id: 'repaired' };
    const favoritesPath = '/mock/userData/favorites.json';
    fs.writeFileSync(favoritesPath, JSON.stringify({ version: 1, images: [original, removed, repaired] }));
    FavoritesService.registerIpcHandlers({
      sourceRootService: { listSourceRoots: async () => [{ sourceId: SOURCE_ID, rootPath: '/mock/target' }] }
    });
    const captured = await FavoritesService.captureTrashedImageFavorites(oldPath, await fs.promises.stat(oldPath));
    expect(captured).toHaveLength(3);
    fs.renameSync(oldPath, newPath);
    const repairedElsewhere = { ...repaired, path: '/mock/external-repair.jpg' };
    fs.writeFileSync(favoritesPath, JSON.stringify({ version: 2, images: [original, repairedElsewhere] }));
    await FavoritesService.rebindMovedImages(captured, {
      sourceId: SOURCE_ID, relativePath: 'a (2).jpg', path: newPath, albumPath: '/mock/target',
      name: 'a (2).jpg', stats: await fs.promises.stat(newPath)
    });
    const data = JSON.parse(fs.readFileSync(favoritesPath, 'utf8'));
    expect(data.images).toEqual([
      expect.objectContaining({ id: 'original', path: newPath, sourceId: SOURCE_ID,
        relativePath: 'a (2).jpg', identity: expect.objectContaining({ sha256: expect.any(String) }) }),
      repairedElsewhere
    ]);
  });

  test('saving removal of one Cos set does not restore it from another set at the same path', async () => {
    const fs = require('fs');
    const old = { id: 'old', cosSetId: 'set-1', path: '/mock/cos' };
    const replacement = { id: 'new', cosSetId: 'set-2', path: old.path };
    const original = { folders: [], albums: [old, replacement], version: 3 };
    fs.writeFileSync('/mock/userData/favorites.json', JSON.stringify(original));
    FavoritesService.registerIpcHandlers();

    const snapshot = await electron.ipcMain.invoke(CHANNELS.LOAD_FAVORITES);
    const saved = await electron.ipcMain.invoke(CHANNELS.SAVE_FAVORITES, { ...snapshot, albums: [old] }, 3);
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

    const snapshot = await electron.ipcMain.invoke(CHANNELS.LOAD_FAVORITES);
    const payload = {
      contentRevision: snapshot.contentRevision,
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
    expect(stored).not.toHaveProperty('contentRevision');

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
        ...await electron.ipcMain.invoke(CHANNELS.LOAD_FAVORITES),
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
      { ...await electron.ipcMain.invoke(CHANNELS.LOAD_FAVORITES), albums: ['x'] },
      storedData.version - 1
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('版本冲突');
    expect(result.currentVersion).toBe(storedData.version);
  });

  test('rejects a stale snapshot after a same-version external favorites restore', async () => {
    const fs = require('fs');
    const storage = '/mock/userData/favorites.json';
    const previous = { version: 4, images: [{ id: 'old', path: '/old.jpg' }] };
    const restored = { version: 4, images: [{ id: 'restored', path: '/restored.jpg' }] };
    fs.writeFileSync(storage, JSON.stringify(previous));
    FavoritesService.registerIpcHandlers();
    const snapshot = await electron.ipcMain.invoke(CHANNELS.LOAD_FAVORITES);
    fs.writeFileSync(storage, JSON.stringify(restored));

    const result = await electron.ipcMain.invoke(CHANNELS.SAVE_FAVORITES, { ...snapshot, images: [] }, 4);
    expect(result).toMatchObject({ success: false, conflict: true, currentVersion: 4, currentData: restored });
    expect(snapshot.contentRevision).toMatch(/^[a-f0-9]{64}$/);
    expect(result.currentData.contentRevision).not.toBe(snapshot.contentRevision);
    expect(JSON.parse(fs.readFileSync(storage, 'utf8'))).toEqual(restored);
  });

  test('does not overwrite an external restore that lands during the save', async () => {
    const fs = require('fs');
    const storage = '/mock/userData/favorites.json';
    const original = { version: 4, images: [] };
    const restored = { version: 4, images: [{ path: '/restored.jpg' }] };
    fs.writeFileSync(storage, JSON.stringify(original));
    const listSourceRoots = jest.fn().mockResolvedValue([]);
    FavoritesService.registerIpcHandlers({ sourceRootService: { listSourceRoots } });
    const snapshot = await electron.ipcMain.invoke(CHANNELS.LOAD_FAVORITES);
    listSourceRoots.mockImplementationOnce(async () => {
      fs.writeFileSync(storage, JSON.stringify(restored));
      return [];
    });

    const result = await electron.ipcMain.invoke(CHANNELS.SAVE_FAVORITES, { ...snapshot, images: [{ path: '/new.jpg' }] }, 4);
    expect(result).toMatchObject({ success: false, conflict: true, currentData: restored });
    expect(JSON.parse(fs.readFileSync(storage, 'utf8'))).toEqual(restored);
  });

  test('keeps Cos favorites usable while a corrupt SourceRoot registry is repaired', async () => {
    const fs = require('fs');
    const { createSourceRootService } = require('../../../src/main/services/SourceRootService');
    const registryPath = '/mock/userData/library-sources-v3.json';
    const cos = { id: 'cos', path: '/mock/Cos/Set', cosSetId: 'set-1' };
    const legacyCos = { id: 'legacy-cos', path: '/mock/Cos/Legacy' };
    const folder = { id: 'folder', path: '/mock/Old/Trip', sourceId: SOURCE_ID, relativePath: 'Trip' };
    const legacyFolder = { id: 'legacy-folder', path: '/mock/New/Trip' };
    const image = { id: 'image', path: '/mock/Old/Trip/a.jpg', sourceId: SOURCE_ID, relativePath: 'Trip/a.jpg' };
    fs.mkdirSync(cos.path, { recursive: true });
    fs.writeFileSync(path.join(cos.path, 'cosset.json'), JSON.stringify({ schema: 'cosset/1', id: 'set-1' }));
    fs.mkdirSync(legacyCos.path);
    fs.writeFileSync(path.join(legacyCos.path, 'cosset.json'), JSON.stringify({ schema: 'cosset/1', id: 'legacy-set' }));
    fs.mkdirSync('/mock/New/Trip', { recursive: true });
    fs.writeFileSync('/mock/New/Trip/a.jpg', 'photo');
    fs.writeFileSync(registryPath, '{bad json');
    fs.writeFileSync('/mock/userData/favorites.json', JSON.stringify({
      version: 1, albums: [cos, legacyCos], folders: [folder, legacyFolder], images: [image]
    }));
    FavoritesService.registerIpcHandlers({
      sourceRootService: createSourceRootService({ registryPath }),
      listAdditionalRoots: () => [{ rootPath: '/mock/Cos' }]
    });

    const snapshot = await electron.ipcMain.invoke(CHANNELS.LOAD_FAVORITES);
    expect(snapshot.albums).toEqual([cos, legacyCos]);
    expect((await electron.ipcMain.invoke(CHANNELS.INSPECT_FAVORITES)).items).toMatchObject([
      { id: 'folder', status: 'offline', reason: 'source-registry-unavailable' },
      { id: 'legacy-folder', status: 'offline', reason: 'source-registry-unavailable' },
      { id: 'cos', status: 'available' },
      { id: 'legacy-cos', status: 'available' },
      { id: 'image', status: 'offline', reason: 'source-registry-unavailable' }
    ]);
    expect(fs.readFileSync(registryPath, 'utf8')).toBe('{bad json');

    fs.writeFileSync(registryPath, JSON.stringify({ schemaVersion: 1, sources: [{
      schemaVersion: 1, sourceId: SOURCE_ID, label: 'Photos', rootPath: '/mock/New', sourceGeneration: 1
    }] }));
    expect((await electron.ipcMain.invoke(CHANNELS.INSPECT_FAVORITES)).items).toMatchObject([
      { id: 'folder', status: 'available', path: '/mock/New/Trip' },
      { id: 'legacy-folder', status: 'available' },
      { id: 'cos', status: 'available' },
      { id: 'legacy-cos', status: 'available' },
      { id: 'image', status: 'available', path: '/mock/New/Trip/a.jpg' }
    ]);
  });

  test('saving favorites handles serialization errors gracefully', async () => {
    FavoritesService.registerIpcHandlers();

    const payload = await electron.ipcMain.invoke(CHANNELS.LOAD_FAVORITES);
    payload.self = payload;

    const result = await electron.ipcMain.invoke(
      CHANNELS.SAVE_FAVORITES,
      payload,
      payload.version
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
    const snapshot = await electron.ipcMain.invoke(CHANNELS.LOAD_FAVORITES);
    const save = await electron.ipcMain.invoke(CHANNELS.SAVE_FAVORITES, { ...snapshot, albums: [] }, 7);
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

    const snapshot = await electron.ipcMain.invoke(CHANNELS.LOAD_FAVORITES);
    const [first, second] = await Promise.all([
      electron.ipcMain.invoke(CHANNELS.SAVE_FAVORITES, { ...snapshot, albums: [{ path: '/a' }] }, 1),
      electron.ipcMain.invoke(CHANNELS.SAVE_FAVORITES, { ...snapshot, albums: [{ path: '/b' }] }, 1)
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
