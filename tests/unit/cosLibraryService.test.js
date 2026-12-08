/** @jest-environment node */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { CosLibraryService } = require('../../src/main/services/CosLibraryService');

describe('CosLibraryService', () => {
  let fixturePath;
  let rootPath;
  let configPath;
  let cachePath;

  beforeEach(() => {
    fixturePath = fs.mkdtempSync(path.join(os.tmpdir(), 'cos-library-'));
    rootPath = path.join(fixturePath, 'library');
    configPath = path.join(fixturePath, 'config', 'roots.json');
    cachePath = path.join(fixturePath, 'cache', 'catalog.json');
    const setPath = path.join(rootPath, 'set-one');
    fs.mkdirSync(setPath, { recursive: true });
    fs.writeFileSync(path.join(setPath, 'cosset.json'), JSON.stringify({
      schema: 'cosset/1',
      id: 'set-one',
      display_name: 'Alice｜初音未来·兔子洞',
      cosers: ['Alice'],
      characters: ['初音未来'],
      looks: ['兔子洞'],
      works: ['VOCALOID'],
      themes: [],
      type: '角色Cos'
    }));
    fs.writeFileSync(path.join(setPath, '01.jpg'), 'image');
  });

  afterEach(() => {
    fs.rmSync(fixturePath, { recursive: true, force: true });
  });

  test('reads normalized root configuration without booting or opening the catalog', async () => {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify({ roots: [{ id: 'test', path: rootPath }] }));
    const readFile = jest.fn((...args) => fs.promises.readFile(...args));
    const service = new CosLibraryService({ configPath, cachePath, fs: { ...fs.promises, readFile } });

    await expect(service.readRootConfig()).resolves.toEqual([
      { id: 'test', path: rootPath, label: 'library', kind: 'sets' }
    ]);
    expect(service.initialized).toBe(false);
    expect(readFile.mock.calls).toEqual([[configPath, 'utf8']]);
    await service.initialize();
    await service.backgroundRefresh;
    expect(readFile.mock.calls.filter(([file]) => file === configPath)).toHaveLength(1);
  });

  test.each([
    ['invalid JSON', '{broken'],
    ['JSON null', 'null'],
    ['missing roots', '{}'],
    ['unknown config version', '{"version":2,"roots":[]}'],
    ['partially invalid roots', '{"roots":[{"id":"old","path":"/Volumes/Old"},{"id":"bad"}]}']
  ])('preserves %s and refuses root changes', async (_kind, original) => {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, original);
    const service = new CosLibraryService({ configPath, cachePath });

    await expect(service.initialize()).resolves.toMatchObject({
      state: 'error', roots: [], configError: expect.stringContaining('原文件已保留')
    });
    await expect(service.addRoot(rootPath)).rejects.toThrow('原文件已保留');
    await expect(service.removeRoot('old')).rejects.toThrow('原文件已保留');
    await expect(service.refresh()).rejects.toThrow('原文件已保留');
    expect(fs.readFileSync(configPath, 'utf8')).toBe(original);
    expect(fs.existsSync(cachePath)).toBe(false);
  });

  test('a root write before initialization also refuses to replace an unreadable config', async () => {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    const original = '{"version":1,"roots":[{"id":"old","path":"/Volumes/Old"}]}';
    fs.writeFileSync(configPath, original);
    const service = new CosLibraryService({
      configPath,
      cachePath,
      fs: {
        ...fs.promises,
        readFile(file, options) {
          if (file === configPath) return Promise.reject(Object.assign(new Error('permission denied'), { code: 'EACCES' }));
          return fs.promises.readFile(file, options);
        }
      }
    });

    await expect(service.addRoot(rootPath)).rejects.toThrow('原文件已保留');
    expect(service.getStatus().state).toBe('error');
    expect(fs.readFileSync(configPath, 'utf8')).toBe(original);
  });

  test('a valid empty config permits adding the first root', async () => {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, '{"version":1,"roots":[]}');
    const service = new CosLibraryService({ configPath, cachePath });

    await expect(service.initialize()).resolves.toMatchObject({ state: 'empty', roots: [] });
    await expect(service.addRoot(rootPath)).resolves.toMatchObject({ state: 'ready' });
    expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).roots).toEqual([
      expect.objectContaining({ path: rootPath })
    ]);
  });

  test('publishes exactly one completion for startup indexing and for removing the last root', async () => {
    const seeded = new CosLibraryService({ configPath, cachePath });
    await seeded.initialize();
    await seeded.addRoot(rootPath);
    const service = new CosLibraryService({ configPath, cachePath });
    const updates = [];
    service.subscribe(({ type, payload }) => {
      if (type === 'status' && !payload.refreshing) updates.push(payload);
    });

    await service.initialize();
    await service.backgroundRefresh;
    expect(updates).toHaveLength(1);
    const [root] = updates[0].roots;
    await service.removeRoot(root.id);
    expect(updates).toHaveLength(2);
    expect(updates[1]).toMatchObject({ state: 'empty', roots: [] });
  });

  test('sorts confirmed first intake separately from changes and retains the last valid ledger', async () => {
    const intakePath = path.join(fixturePath, 'intake.json');
    const first = path.join(rootPath, 'set-one');
    fs.mkdirSync(path.join(rootPath, 'set-two'));
    fs.writeFileSync(path.join(rootPath, 'set-two', 'cosset.json'), JSON.stringify({ schema: 'cosset/1', id: 'set-two' }));
    fs.writeFileSync(intakePath, JSON.stringify({ schema: 'cos-first-intake/1', entries: [
      { id: 'set-one', date: '2026-11-05', source: 'receipt' }
    ] }));
    const service = new CosLibraryService({ configPath, cachePath, intakePath });
    await service.initialize();
    await service.addRoot(rootPath);
    const recent = { sortBy: 'firstIntakeAt', sortDirection: 'desc' };
    expect(service.listSets(recent).items.map(item => item.id)).toEqual(['set-one']);
    expect(service.getSet('set-one').firstIntakeAt).toBe(Date.parse('2026-11-05T00:00:00+08:00'));
    fs.renameSync(first, path.join(rootPath, 'renamed'));
    fs.writeFileSync(path.join(rootPath, 'set-two', 'extra.jpg'), 'image');
    fs.writeFileSync(intakePath, '{}');
    await service.refresh();
    expect(service.getStatus().intakeError).toBeTruthy();
    expect(service.listSets(recent).items.map(item => item.id)).toEqual(['set-one']);
    expect(service.listSets({}).total).toBe(2);
    const restored = new CosLibraryService({ configPath, cachePath, intakePath });
    await restored.initialize();
    expect(restored.listSets(recent).items.map(item => item.id)).toEqual(['set-one']);
    await restored.backgroundRefresh;
  });

  test('intake sorting keeps undated sets after confirmed dates for pages, navigation and refreshed indexes', async () => {
    for (const [id, displayName] of [
      ['set-early', '套图 30'], ['set-new', '套图 20'], ['set-tie-10', '套图 15'],
      ['set-tie-2', '套图 15'], ['set-old-2', '套图 2'], ['set-old-10', '套图 10']
    ]) {
      const folder = path.join(rootPath, id);
      fs.mkdirSync(folder);
      fs.writeFileSync(path.join(folder, 'cosset.json'), JSON.stringify({
        schema: 'cosset/1', id, display_name: displayName, cosers: ['Alice']
      }));
      fs.writeFileSync(path.join(folder, '01.jpg'), 'image');
    }
    const intakePath = path.join(fixturePath, 'intake.json');
    const writeLedger = (newDate) => fs.writeFileSync(intakePath, JSON.stringify({
      schema: 'cos-first-intake/1',
      entries: [
        ['set-early', '2026-11-01'], ['set-new', newDate],
        ['set-tie-10', '2026-11-05'], ['set-tie-2', '2026-11-05']
      ].map(([id, date]) => ({ id, date, source: 'receipt' }))
    }));
    writeLedger('2026-11-10');
    const service = new CosLibraryService({ configPath, cachePath, intakePath });
    await service.initialize();
    await service.addRoot(rootPath);

    const options = { coserId: 'coser:Alice', sortBy: 'intakeAt' };
    const desc = { ...options, sortDirection: 'desc' };
    const asc = { ...options, sortDirection: 'asc' };
    const undated = ['set-one', 'set-old-2', 'set-old-10'];
    const newest = ['set-new', 'set-tie-2', 'set-tie-10', 'set-early', ...undated];
    const oldest = ['set-early', 'set-tie-2', 'set-tie-10', 'set-new', ...undated];

    for (const [sort, expected] of [[desc, newest], [asc, oldest]]) {
      const page = service.listSets({ ...sort, limit: 2, offset: 3 });
      expect(page.total).toBe(expected.length);
      expect(page.items.map(({ id }) => id)).toEqual(expected.slice(3, 5));
      expect(service.listSets(sort).items.map(({ id }) => id)).toEqual(expected);
      expect(service.listSetIds(sort)).toEqual(expected);
      expect(service.listSetIds({ ...sort, includeUnavailable: true })).toEqual(expected);
    }
    expect(service.listSets({ sortBy: 'firstIntakeAt', sortDirection: 'desc' }).items.map(({ id }) => id))
      .toEqual(['set-new', 'set-tie-2', 'set-tie-10', 'set-early']);

    writeLedger('2026-11-05');
    await service.refresh();
    const refreshed = ['set-tie-2', 'set-tie-10', 'set-new', 'set-early', ...undated];
    expect(service.listSets(desc).items.map(({ id }) => id)).toEqual(refreshed);
    expect(service.listSetIds(desc)).toEqual(refreshed);
  });

  test('serves a usable cached index before the online refresh finishes', async () => {
    const seeded = new CosLibraryService({ configPath, cachePath });
    await seeded.initialize();
    await seeded.addRoot(rootPath);
    const service = new CosLibraryService({ configPath, cachePath });
    let finish;
    jest.spyOn(service, 'refresh').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    let ready = false;
    const initialization = service.initialize().then(status => { ready = true; return status; });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(ready).toBe(true);
    expect(service.listSets({}).total).toBe(1);
    finish?.({ ok: true });
    await initialization;
  });

  test('supplies runtime favorite paths and cover previews without persisting absolute paths in the catalog cache', async () => {
    const service = new CosLibraryService({ configPath, cachePath });
    await service.initialize();
    await service.addRoot(rootPath);
    const before = fs.readFileSync(cachePath, 'utf8');
    const list = service.listSets({});
    const expected = [{ path: path.join(rootPath, 'set-one'), online: true,
      previewImagePath: path.join(rootPath, 'set-one', '01.jpg') }];
    expect(list.items[0].favoriteTargets).toEqual(expected);
    expect(service.getSet('set-one').favoriteTargets).toEqual(expected);
    expect(fs.readFileSync(cachePath, 'utf8')).toBe(before);
    expect(before).not.toContain(rootPath);

    fs.renameSync(rootPath, `${rootPath}-offline`);
    const restored = new CosLibraryService({ configPath, cachePath });
    await restored.initialize();
    expect(restored.getSet('set-one').favoriteTargets).toEqual([
      { path: path.join(rootPath, 'set-one'), online: false, previewImagePath: null }
    ]);
  });

  test('persists roots and a path-free cache, then keeps cached sets when the root is offline', async () => {
    const service = new CosLibraryService({ configPath, cachePath, now: () => 1234 });
    await service.initialize();
    expect(service.getStatus()).toMatchObject({ state: 'empty', roots: [] });

    const added = await service.addRoot(rootPath);
    expect(added).toMatchObject({ state: 'ready', summary: { setCount: 1 } });
    expect(added.roots[0]).toMatchObject({ label: 'library', status: 'online' });
    expect(added.roots[0]).not.toHaveProperty('path');
    expect(service.getStatus({ includeRootPaths: true }).roots[0].path).toBe(rootPath);
    expect(service.listCharacters().items[0]).toMatchObject({ name: '初音未来', setCount: 1 });
    expect(await service.resolveSetAlbumPath('set-one')).toBe(path.join(rootPath, 'set-one'));

    const cacheContents = fs.readFileSync(cachePath, 'utf8');
    expect(cacheContents).not.toContain(rootPath);
    expect(cacheContents.startsWith('{"version":2')).toBe(true);

    fs.renameSync(rootPath, `${rootPath}-offline`);
    const restored = new CosLibraryService({ configPath, cachePath, now: () => 5678 });
    await restored.initialize();

    expect(restored.getStatus()).toMatchObject({
      state: 'partial',
      summary: { setCount: 1 },
      roots: [{ label: 'library', status: 'offline' }]
    });
    expect(restored.listSets({ characterId: 'character:初音未来' }).total).toBe(1);
    expect(restored.getSet('set-one')).toMatchObject({ status: 'offline' });
    expect(await restored.resolveSetAlbumPath('set-one')).toBeNull();
    await expect(restored.refresh()).resolves.toMatchObject({ ok: false, code: 'OFFLINE_ROOTS' });
  });

  test('removes a configured root and clears the catalog when none remain', async () => {
    const service = new CosLibraryService({ configPath, cachePath });
    await service.initialize();
    const status = await service.addRoot(rootPath);
    const removed = await service.removeRoot(status.roots[0].id);

    expect(removed).toMatchObject({ state: 'empty', roots: [], summary: { setCount: 0 } });
    expect(service.listSets().total).toBe(0);
  });

  test('reports a root enumeration error before any cache exists and clears it after retry', async () => {
    let denied = true;
    const fsApi = {
      ...fs.promises,
      readdir: async (directory, options) => {
        if (directory === rootPath && denied) {
          throw Object.assign(new Error('permission denied reading library'), { code: 'EACCES' });
        }
        return fs.promises.readdir(directory, options);
      }
    };
    const service = new CosLibraryService({ configPath, cachePath, fs: fsApi });
    await service.initialize();
    const firstScan = await service.addRoot(rootPath);
    expect(firstScan).toMatchObject({
      state: 'partial',
      cached: false,
      errors: [{ relativePath: '', code: 'EACCES', message: 'permission denied reading library' }]
    });
    await expect(service.refresh()).resolves.toMatchObject({
      ok: false, code: 'INDEX_READ_FAILED', refreshedRoots: 0, state: 'partial', refreshing: false
    });

    denied = false;
    await expect(service.refresh()).resolves.toMatchObject({
      ok: true, state: 'ready', errors: [], summary: { setCount: 1 }
    });
  });

  test('refreshing an album updates its nested media and mtime without scanning the library', async () => {
    const setPath = path.join(rootPath, 'set-one');
    const imagePath = path.join(setPath, '01.jpg');
    const otherSet = path.join(rootPath, 'set-two');
    fs.mkdirSync(otherSet);
    fs.writeFileSync(path.join(otherSet, 'cosset.json'), JSON.stringify({ schema: 'cosset/1', id: 'set-two' }));
    const readdir = jest.fn((...args) => fs.promises.readdir(...args));
    const service = new CosLibraryService({ configPath, cachePath, fs: { ...fs.promises, readdir } });
    await service.initialize();
    await service.addRoot(rootPath);
    const before = await service.getSetImagesPage('set-one');

    fs.writeFileSync(imagePath, 'replacement image');
    fs.utimesSync(imagePath, new Date('2026-11-20'), new Date('2026-11-20'));
    fs.mkdirSync(path.join(setPath, 'nested'));
    fs.writeFileSync(path.join(setPath, 'nested', '02.jpg'), 'nested image');
    readdir.mockClear();
    const refreshed = await service.getSetImagesPage('set-one', { forceRefresh: true, limit: 1 });
    const nextPage = await service.getSetImagesPage('set-one', { offset: 1, limit: 1 });

    expect(readdir.mock.calls.map(([dir]) => dir)).toEqual([setPath, path.join(setPath, 'nested')]);
    expect(refreshed).toMatchObject({ success: true, totalCount: 2, hasMore: true });
    expect(refreshed.images[0]).toMatchObject({ path: imagePath, mtimeMs: fs.statSync(imagePath).mtimeMs });
    expect(refreshed.images[0].lastModified).not.toEqual(before.images[0].lastModified);
    expect(nextPage.images[0].name).toBe(path.join('nested', '02.jpg'));
    expect(refreshed.snapshotRev).toEqual(expect.any(Number));
    expect(nextPage.snapshotRev).toBe(refreshed.snapshotRev);
    expect(before.snapshotRev).not.toBe(refreshed.snapshotRev);
    expect(service.getSet('set-one').imageCount).toBe(2);
    service.invalidateMediaPath(imagePath);
    const afterDelete = await service.getSetImagesPage('set-one', { locationId: refreshed.locationId });
    expect(afterDelete.snapshotRev).not.toBe(refreshed.snapshotRev);
    expect(afterDelete.images.map(image => image.name)).toEqual([path.join('nested', '02.jpg')]);
  });

  test('disambiguates configured roots that share the same folder name', async () => {
    const firstRoot = path.join(fixturePath, 'Collection', 'library');
    const secondRoot = path.join(fixturePath, 'CosPool', 'library');
    fs.mkdirSync(firstRoot, { recursive: true });
    fs.mkdirSync(secondRoot, { recursive: true });

    const service = new CosLibraryService({ configPath, cachePath });
    await service.initialize();
    await service.addRoot(firstRoot);
    const status = await service.addRoot(secondRoot);

    expect(status.roots.map((root) => root.label)).toEqual([
      'library · Collection',
      'library · CosPool'
    ]);
  });

  test('旧版共享快照迁移时，判断副本是否存在不解析它', async () => {
    const crypto = require('crypto');
    const rootId = `root:${crypto.createHash('sha1').update(rootPath).digest('hex')}`;

    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify({
      version: 1,
      roots: [{ id: rootId, path: rootPath, label: 'library' }]
    }));
    // 旧版共享快照：有 catalog、没有 rootCatalogs，会走迁移分支
    fs.writeFileSync(cachePath, JSON.stringify({
      version: 2,
      createdAt: '2026-01-01T00:00:00.000Z',
      catalog: {
        sets: [{
          id: 'set-one',
          locations: [{ rootId, relativePath: 'set-one' }],
          media: [{ rootId, relativePath: 'set-one/01.jpg' }]
        }]
      }
    }));

    const pre34Path = `${cachePath}.pre-3.4.json`;
    const readSpy = jest.spyOn(fs.promises, 'readFile');

    try {
      const service = new CosLibraryService({ configPath, cachePath });
      await service.initialize();

      const readPaths = readSpy.mock.calls.map((call) => call[0]);
      // 副本实测 29MB；为了判断「它在不在」而把它读进来解析是纯浪费
      expect(readPaths).not.toContain(pre34Path);
      // 但迁移副本本身仍然要被写出来
      expect(fs.existsSync(pre34Path)).toBe(true);
    } finally {
      readSpy.mockRestore();
    }
  });
});

describe('Cos physical copies', () => {
  let fixture;
  let roots;
  let service;

  beforeEach(async () => {
    fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'cos-copy-'));
    roots = ['a', 'b'].map(name => path.join(fixture, name));
    for (const root of roots) {
      const album = path.join(root, 'original');
      fs.mkdirSync(album, { recursive: true });
      fs.writeFileSync(path.join(album, 'cosset.json'), JSON.stringify({ schema: 'cosset/1', id: 'stable' }));
    }
    fs.writeFileSync(path.join(roots[1], 'original', '01.jpg'), 'first');
    fs.writeFileSync(path.join(roots[1], 'original', '02.jpg'), 'second');
    const configPath = path.join(fixture, 'roots.json');
    fs.writeFileSync(configPath, JSON.stringify({ roots: roots.map((root, index) => ({ id: `root-${index}`, path: root })) }));
    service = new CosLibraryService({ configPath, cachePath: path.join(fixture, 'cache.json') });
    await service.initialize();
    await service.backgroundRefresh;
  });

  afterEach(() => fs.rmSync(fixture, { recursive: true, force: true }));

  test('opens and refreshes the nonempty copy, and reveals the exact copy used for paging and covers', async () => {
    const albumPath = path.join(roots[1], 'original');
    const page = await service.getSetImagesPage('stable', { limit: 1 });
    const { locationId } = page;
    expect(page).toMatchObject({ locationId: expect.any(String), albumPath, totalCount: 2 });
    const refresh = await service.getSetImagesPage('stable', { forceRefresh: true, locationId });
    expect(refresh).toMatchObject({ locationId, albumPath, totalCount: 2 });
    await expect(service.resolveSetAlbumPath('stable', { locationId })).resolves.toBe(albumPath);
    const set = service.getSet('stable', { locationId });
    expect(set.favoriteTargets[0].path).toBe(albumPath);
    expect(service.resolveMediaPath(set.coverMediaId)).toBe(path.join(albumPath, '01.jpg'));
    expect(set.locations).toEqual(expect.arrayContaining([
      expect.objectContaining({ rootId: 'root-0', imageCount: 0, empty: true }),
      expect.objectContaining({ rootId: 'root-1', imageCount: 2, empty: false })
    ]));
  });

  test('reconnects normal opens and bound refreshes after a rename without scanning on pagination', async () => {
    const original = path.join(roots[1], 'original');
    const renamed = path.join(roots[1], 'new name');
    const twice = path.join(roots[1], 'newer name');
    const refresh = jest.spyOn(service, 'refresh');
    const first = await service.getSetImagesPage('stable', { limit: 1 });
    fs.renameSync(original, renamed);
    const [normal, parallel] = await Promise.all([
      service.getSetImagesPage('stable', { limit: 1 }),
      service.resolveSetAlbumPath('stable')
    ]);
    expect(normal).toMatchObject({ locationId: first.locationId, albumPath: renamed, totalCount: 2 });
    expect(parallel).toBe(renamed);
    expect(refresh).toHaveBeenCalledTimes(1);
    await expect(service.getSetImagesPage('stable', { locationId: normal.locationId, offset: 1 }))
      .resolves.toMatchObject({ albumPath: renamed, images: [{ path: path.join(renamed, '02.jpg') }] });
    expect(refresh).toHaveBeenCalledTimes(1);
    fs.renameSync(renamed, twice);
    await expect(service.getSetImagesPage('stable', { locationId: normal.locationId, forceRefresh: true }))
      .resolves.toMatchObject({ locationId: first.locationId, albumPath: twice, totalCount: 2 });
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  test('a new open sees the current content version after a same-name overwrite', async () => {
    const page = await service.getSetImagesPage('stable', { limit: 1 });
    const image = page.images[0];
    fs.writeFileSync(image.path, 'different content');
    const replacement = new Date('2026-11-20T00:00:00Z');
    fs.utimesSync(image.path, replacement, replacement);
    const reopened = await service.getSetImagesPage('stable', { limit: 1 });
    expect(reopened.locationId).toBe(page.locationId);
    expect(reopened.images[0]).toMatchObject({ path: image.path, mtimeMs: replacement.getTime(), size: 17 });
  });

  test('an automatic update cannot repeatedly rebuild an unavailable set', async () => {
    fs.rmSync(path.join(roots[0], 'original'), { recursive: true });
    fs.rmSync(path.join(roots[1], 'original'), { recursive: true });
    const refresh = jest.spyOn(service, 'refresh');
    await expect(service.getSetImagesPage('stable')).resolves.toMatchObject({ success: false });
    await expect(service.getSetImagesPage('stable', { refreshIfMissing: false })).resolves.toMatchObject({ success: false });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  test('changes only the bound copy on refresh and sends distinct set events for refresh and deletion', async () => {
    const albumPath = path.join(roots[1], 'original');
    const { locationId } = await service.getSetImagesPage('stable');
    const listener = jest.fn();
    service.subscribe(listener);
    const added = path.join(albumPath, '03.jpg');
    fs.writeFileSync(added, 'third');
    fs.writeFileSync(path.join(roots[0], 'original', 'copy-a.jpg'), 'other copy');
    await service.getSetImagesPage('stable', { locationId, forceRefresh: true });
    expect(service.getSet('stable').locations.find(location => location.rootId === 'root-0').imageCount).toBe(0);
    expect(listener).toHaveBeenLastCalledWith({ type: 'set', payload: expect.objectContaining({ setId: 'stable', locationId }) });
    fs.unlinkSync(added);
    expect(service.invalidateMediaPath(added)).toBe(true);
    expect(listener).toHaveBeenCalledTimes(2);
    await expect(service.getSetImagesPage('stable', { locationId })).resolves.toMatchObject({ totalCount: 2 });
  });
});

test('page media and its bound cover remain from the same catalog generation during a rename', async () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'cos-page-generation-'));
  const configPath = path.join(fixture, 'roots.json');
  const root = path.join(fixture, 'photos');
  const before = path.join(root, 'before');
  const after = path.join(root, 'after');
  fs.mkdirSync(before, { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify({ roots: [{ id: 'root', path: root }] }));
  fs.writeFileSync(path.join(before, 'cosset.json'), JSON.stringify({ schema: 'cosset/1', id: 'logical' }));
  fs.writeFileSync(path.join(before, 'photo.jpg'), 'test');
  const service = new CosLibraryService({ configPath, cachePath: path.join(fixture, 'catalog.json') });
  const files = require('../../src/main/services/FileSystemService');
  const realGetPage = files.getAlbumImagesPage;
  let announce;
  let resume;
  const started = new Promise(resolve => { announce = resolve; });
  const paused = new Promise(resolve => { resume = resolve; });
  const getPage = jest.spyOn(files, 'getAlbumImagesPage').mockImplementationOnce(async (...args) => {
    const oldPage = await realGetPage(...args);
    announce();
    await paused;
    return oldPage;
  });
  try {
    await service.initialize();
    await service.backgroundRefresh;
    const pendingPage = service.getSetImagesPage('logical', { limit: 2 });
    await started;
    fs.renameSync(before, after);
    await service.refresh();
    resume();
    const page = await pendingPage;
    expect(page.set.favoriteTargets[0].path).toBe(after);
    expect(page.images.map(image => image.path)).toEqual([path.join(after, 'photo.jpg')]);
  } finally {
    resume();
    getPage.mockRestore();
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});
