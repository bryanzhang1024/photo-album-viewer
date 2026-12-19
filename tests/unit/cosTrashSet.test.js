/** @jest-environment node */

const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { CosCatalogService } = require('../../src/main/services/CosCatalogService');
const { CosExclusionService } = require('../../src/main/services/CosExclusionService');
const { CosLibraryService } = require('../../src/main/services/CosLibraryService');

const id = 'CS-test';
const metadata = {
  schema: 'cosset/1', id, display_name: '作品', original_name: 'No.69 原名',
  cosers: ['署名'], characters: ['角色'], character_aliases: { 角色: ['别名'] },
  looks: ['造型'], merged_sources: [{ title: '另一个来源', extra: true }]
};
const emptyList = { schema: 'cos-exclusion/1', items: [] };

describe('whole Cos set trash', () => {
  let fixture, root, album, listPath, configPath, cachePath, service, exclusionService, trashItem, favorites;
  const readList = async () => JSON.parse(await fs.readFile(listPath, 'utf8'));
  const putSet = async (directory, data = metadata) => {
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, 'cosset.json'), JSON.stringify(data));
    await fs.writeFile(path.join(directory, '1.jpg'), 'fixture');
  };
  const remove = (locationId = service.catalog.getLocation(id)?.locationId) =>
    service.trashSet(id, { locationId }, { trashItem, favorites });

  beforeEach(async () => {
    fixture = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cos-trash-')));
    root = path.join(fixture, '300-Cos套图库');
    album = path.join(root, 'album');
    listPath = path.join(fixture, '不保留清单.json');
    configPath = path.join(fixture, 'roots.json');
    cachePath = path.join(fixture, 'cache.json');
    await putSet(album);
    await putSet(path.join(fixture, '301-Cos视频', 'album'));
    await fs.writeFile(listPath, JSON.stringify(emptyList));
    exclusionService = new CosExclusionService({ metadataDir: fixture, lockExecutor: (_lock, update) => update() });
    service = new CosLibraryService({ configPath, cachePath, approvedTrashRoots: [root], exclusionService });
    await service.addRoot(root);
    trashItem = jest.fn(directory => fs.rename(directory, path.join(fixture, 'trash')));
    favorites = {
      captureTrashedSetFavorites: jest.fn(async () => ['captured']),
      removeTrashedSetFavorites: jest.fn(async () => {})
    };
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await fs.rm(fixture, { recursive: true, force: true });
  });

  test.each([
    ['not allowlisted', ({ library }) => library.approvedTrashRoots.clear(), '正式 300'],
    ['root itself', ({ location }) => { location.relativePath = '.'; }, '直接子目录'],
    ['nested directory', ({ location }) => { location.relativePath = 'nested/album'; }, '直接子目录'],
    ['escape', ({ location }) => { location.relativePath = '../elsewhere'; }, '直接子目录'],
    ['offline snapshot', ({ location }) => { location.status = 'offline'; }, '不可用'],
    ['wrong id', ({ write }) => write({ ...metadata, id: 'CS-unrelated' }), '不一致'],
    ['wrong schema', ({ write }) => write({ ...metadata, schema: 'cosset/2' }), '不一致'],
    ['linked album', async ({ directory }) => {
      await fs.rename(directory, directory + '-real');
      await fs.symlink(directory + '-real', directory);
    }, '符号链接'],
    ['linked metadata', async ({ directory }) => {
      const file = path.join(directory, 'cosset.json');
      await fs.rename(file, file + '-real');
      await fs.symlink(file + '-real', file);
    }, 'ELOOP']
  ])('rejects %s without writing a tombstone or calling the trash', async (_name, change, error) => {
    await change({
      library: service, location: service.catalog.getLocation(id), directory: album,
      write: data => putSet(album, data)
    });
    await expect(remove()).resolves.toMatchObject({ success: false, error: expect.stringContaining(error) });
    expect(trashItem).not.toHaveBeenCalled();
    expect(await readList()).toEqual(emptyList);
  });

  test('rejects multiple online locations without silently switching', async () => {
    await putSet(path.join(root, 'other'));
    await service.refresh();
    await expect(remove()).resolves.toMatchObject({ success: false, error: expect.stringContaining('多个在线副本') });
    expect(trashItem).not.toHaveBeenCalled();
  });

  test.each(['replacement before operation', 'replacement after pending', 'metadata change after pending'])(
    'checks identity: %s', async mode => {
      const change = async () => {
        if (mode.startsWith('metadata')) return putSet(album, { ...metadata, id: 'CS-new' });
        await fs.rename(album, album + '-old');
        await putSet(album);
      };
      if (mode.endsWith('before operation')) await change();
      else {
        const begin = exclusionService.beginPending.bind(exclusionService);
        jest.spyOn(exclusionService, 'beginPending').mockImplementation(async entry => {
          const result = await begin(entry);
          await change();
          return result;
        });
      }
      await expect(remove()).resolves.toMatchObject({ success: false });
      expect(trashItem).not.toHaveBeenCalled();
      expect(await readList()).toEqual(emptyList);
    }
  );

  test.each(['corrupt', 'wrong schema', 'missing', 'read only'])('fails closed on %s management data', async mode => {
    if (mode === 'corrupt') await fs.writeFile(listPath, '{');
    if (mode === 'wrong schema') await fs.writeFile(listPath, '{"schema":"other","items":[]}');
    if (mode === 'missing') await fs.unlink(listPath);
    if (mode === 'read only') {
      exclusionService.fs = { ...fs, open: async () => { throw Object.assign(new Error('read only'), { code: 'EROFS' }); } };
    }
    await expect(remove()).resolves.toMatchObject({ success: false, error: expect.stringContaining('不保留清单') });
    expect(trashItem).not.toHaveBeenCalled();
    await expect(fs.stat(album)).resolves.toBeDefined();
  });

  test.each([true, false])('shell failure, original inode still present: %s', async originalPresent => {
    trashItem.mockImplementationOnce(async directory => {
      if (!originalPresent) {
        await fs.rename(directory, directory + '-old');
        await putSet(directory);
      }
      throw new Error('shell error');
    });
    await expect(remove()).resolves.toMatchObject({
      success: false, error: expect.stringContaining(originalPresent ? '原目录仍在' : '结果不确定')
    });
    if (originalPresent) expect(await readList()).toEqual(emptyList);
    else expect((await readList()).items).toMatchObject([{ status: 'pending' }]);
    expect(favorites.removeTrashedSetFavorites).not.toHaveBeenCalled();
  });

  test('writes pending before calling shell; commit error remains visible and does not undo cleanup', async () => {
    jest.spyOn(exclusionService, 'commitPending').mockRejectedValue(new Error('commit failed'));
    const move = trashItem.getMockImplementation();
    trashItem.mockImplementationOnce(async directory => {
      expect(favorites.captureTrashedSetFavorites).toHaveBeenCalledTimes(1);
      expect((await readList()).items).toMatchObject([{
        status: 'pending', set_id: id, release_no: 'NO.069', merged_sources: metadata.merged_sources,
        video_301_status: 'untouched', folder_name: 'album', coser: '署名', source_keys: []
      }]);
      return move(directory);
    });
    await expect(remove()).resolves.toMatchObject({
      success: true, partialFailure: true, warning: '套图已移入废纸篓，但排除记录状态待核验'
    });
    expect((await readList()).items).toMatchObject([{ status: 'pending' }]);
    expect(favorites.removeTrashedSetFavorites).toHaveBeenCalledWith(['captured']);
    await expect(fs.stat(path.join(fixture, '301-Cos视频', 'album'))).resolves.toBeDefined();
  });

  test('coalesces duplicate clicks and does not delete a replacement at the same path', async () => {
    const locationId = service.catalog.getLocation(id).locationId;
    const first = remove(locationId);
    await expect(remove(locationId)).resolves.toMatchObject({ code: 'SET_TRASH_IN_PROGRESS' });
    await expect(first).resolves.toMatchObject({ success: true, removedSetId: id });
    await putSet(album);
    await service.refresh();
    await expect(remove(locationId)).resolves.toMatchObject({ success: false });
    expect(trashItem).toHaveBeenCalledTimes(1);
    expect(service.catalog.getLocation(id).locationId).not.toEqual(locationId);
    expect((await readList()).items).toMatchObject([{ status: 'committed' }]);
  });

  test.each([true, false])('replays stale scan and sweeps every index (scan got inode: %s)', async gotInode => {
    const updates = [];
    service.subscribe(update => updates.push(update));
    const original = CosCatalogService.prototype.buildIndex;
    let scanned, release;
    const scanHasOldAlbum = new Promise(resolve => { scanned = resolve; });
    const resume = new Promise(resolve => { release = resolve; });
    jest.spyOn(CosCatalogService.prototype, 'buildIndex').mockImplementationOnce(async function (...args) {
      if (!gotInode) {
        this.fs = { ...fs, stat: file => file === album
          ? Promise.reject(Object.assign(new Error('gone'), { code: 'ENOENT' }))
          : fs.stat(file) };
      }
      const result = await original.apply(this, args);
      scanned();
      await resume;
      return result;
    });
    const refresh = service.refreshOnce();
    await scanHasOldAlbum;
    const locationId = service.catalog.getLocation(id).locationId;
    try {
      await expect(remove(locationId)).resolves.toMatchObject({ success: true, removedSetId: id });
      const catalog = service.catalog;
      for (const key of ['sets', 'characterSets', 'coserSets', 'characterLookSets',
        'characterAliases', 'mediaPaths', 'setIdsByAlbumPath', 'setListCache']) {
        expect(catalog[key].size).toBe(0);
      }
      expect(catalog.personGroupsCache).toBeNull();
    } finally {
      release();
      await refresh;
    }
    expect(service.catalog.sets.size).toBe(0);
    expect(service.summary.setCount).toBe(0);
    expect(updates).toEqual(expect.arrayContaining(['set', 'status'].map(type => ({
      type, payload: expect.objectContaining({ removedSetId: id, locationId })
    }))));
    const saved = JSON.parse(await fs.readFile(cachePath, 'utf8'));
    expect(Object.values(saved.rootCatalogs)[0].sets).toEqual([]);
    expect(saved.deletedLocations).toEqual([expect.objectContaining({ setId: id, locationId, dev: expect.any(Number), ino: expect.any(Number) })]);
    await expect(service.getSetImagesPage(id, { locationId })).resolves.toMatchObject({
      code: 'SET_TRASHED', error: '套图已移到废纸篓'
    });
  });

  test('removeSetLocation preserves a second location and reselects it', async () => {
    await putSet(path.join(root, 'other'));
    await service.refresh();
    const catalog = service.catalog;
    const removed = catalog.getLocation(id);
    const kept = catalog.sets.get(id).locations.find(copy => copy !== removed);
    expect(catalog.removeSetLocation(id, removed.locationId)).toBe(true);
    expect(catalog.getLocation(id)).toBe(kept);
    expect(catalog.sets.get(id).locations).toEqual([kept]);
    expect(catalog.setIdsByAlbumPath.has(removed.albumPath)).toBe(false);
    expect(catalog.resolveMediaPath(removed.media[0].id)).toBeFalsy();
    expect(catalog.resolveMediaPath(kept.media[0].id)).toBe(kept.media[0].absolutePath);
  });
});
