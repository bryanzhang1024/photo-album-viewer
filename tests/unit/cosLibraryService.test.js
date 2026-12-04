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
    expect(service.getSet('set-one').imageCount).toBe(2);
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
