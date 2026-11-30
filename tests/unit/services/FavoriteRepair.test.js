/** @jest-environment node */
const fs = require('fs').promises;
const os = require('os');
const path = require('path');

const { createFavoriteRepair } = require('../../../src/main/services/FavoriteRepair');
const { captureFavoriteIdentity, inspectFavorite } = require('../../../src/main/services/FavoriteIdentity');

describe('favorite repair plans', () => {
  let source;
  let other;
  let temp;
  let state;
  let repair;
  let cosPaths;

  beforeEach(async () => {
    temp = await fs.mkdtemp(path.join(os.tmpdir(), 'favorite-repair-'));
    source = path.join(temp, 'original');
    other = path.join(temp, 'new-location');
    await fs.mkdir(source);
    await fs.mkdir(other);
    state = { version: 4, folders: [], albums: [], images: [], collections: [] };
    cosPaths = [];
    const roots = [{ sourceId: 'original-source', rootPath: source }];
    repair = createFavoriteRepair({
      loadFavorites: async () => state,
      listSourceRoots: async () => roots,
      listCosAlbums: async () => cosPaths,
      transact: async (version, update) => {
        if (version !== undefined && version !== state.version) {
          return { success: false, conflict: true };
        }
        try {
          const { data, ...result } = await update(state, roots);
          state = { ...data, version: state.version + 1 };
          return { success: true, ...result };
        } catch (error) {
          return { success: false, error: error.message };
        }
      }
    });
  });

  afterEach(async () => {
    await fs.rm(temp, { recursive: true, force: true });
  });

  async function favorite(collection, relativePath, { content, ...extras } = {}) {
    const absolute = path.join(source, relativePath);
    const item = {
      id: 'favorite-' + state[collection].length,
      path: absolute,
      sourceId: 'original-source',
      relativePath,
      addedAt: 120,
      ...extras
    };
    if (collection === 'images') {
      await fs.mkdir(path.dirname(absolute), { recursive: true });
      await fs.writeFile(absolute, content || 'first');
    } else {
      await fs.mkdir(absolute, { recursive: true });
    }
    item.identity = await captureFavoriteIdentity(collection, item, [
      { sourceId: 'original-source', rootPath: source }
    ]);
    state[collection].push(item);
    return item;
  }

  function choose(item, candidate = item.candidates[0]) {
    return { collection: item.collection, id: item.id, candidateId: candidate.id };
  }

  test('finds moved folders and renamed photos by same-volume object identity', async () => {
    const album = await favorite('albums', 'old-album');
    const folder = await favorite('folders', 'old-folder');
    await favorite('images', 'old-album/001.jpg', { albumPath: album.path });
    const newAlbum = path.join(source, 'deeper', 'renamed-album');
    const newFolder = path.join(source, 'deeper', 'renamed-folder');
    await fs.mkdir(path.dirname(newAlbum));
    await fs.rename(album.path, newAlbum);
    await fs.rename(folder.path, newFolder);
    const newImage = path.join(newAlbum, 'renamed.jpg');
    await fs.rename(path.join(newAlbum, '001.jpg'), newImage);

    const plan = await repair.plan({});
    expect(plan.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ collection: 'folders', status: 'verified',
        candidates: [expect.objectContaining({ path: newFolder, reason: '同盘移动' })] }),
      expect.objectContaining({ collection: 'albums', status: 'verified',
        candidates: [expect.objectContaining({ path: newAlbum, reason: '同盘移动' })] }),
      expect.objectContaining({ collection: 'images', status: 'verified',
        candidates: [expect.objectContaining({ path: newImage, reason: '同盘移动' })] })
    ]));
    expect(state.images[0].path).toContain('001.jpg');
    expect(await repair.commit({ planId: plan.planId, selections: plan.items.map((item) => choose(item)) }))
      .toMatchObject({ success: true, appliedCount: 3 });
    expect(state.images[0]).toMatchObject({ path: newImage, albumPath: newAlbum, addedAt: 120 });
  });

  test('verifies a copied photo by hash inside its moved unfavorited album', async () => {
    const image = await favorite('images', 'old-album/001.jpg');
    const newAlbum = path.join(source, 'renamed-album');
    await fs.rename(path.dirname(image.path), newAlbum);
    const newImage = path.join(newAlbum, 'renamed.jpg');
    await fs.copyFile(path.join(newAlbum, '001.jpg'), newImage);
    await fs.unlink(path.join(newAlbum, '001.jpg'));

    const plan = await repair.plan({});
    expect(plan.items[0]).toMatchObject({
      status: 'verified', candidates: [{ path: newImage, reason: '内容指纹完全一致' }]
    });
  });

  test('offers a renamed copied folder with matching direct children only for review', async () => {
    const folder = await favorite('folders', 'old-folder');
    await fs.writeFile(path.join(folder.path, 'notes.txt'), 'first');
    folder.identity = await captureFavoriteIdentity('folders', folder);
    const moved = path.join(other, 'renamed-folder');
    await fs.mkdir(moved);
    await fs.copyFile(path.join(folder.path, 'notes.txt'), path.join(moved, 'notes.txt'));
    await fs.rm(folder.path, { recursive: true });

    const plan = await repair.plan({ scopePath: other });
    expect(plan.items[0]).toMatchObject({
      status: 'review', candidates: [{ path: moved, reason: expect.stringContaining('直接子项') }]
    });
  });

  test('verifies full SHA-256 after copying to a selected scope, never same name or size alone', async () => {
    const image = await favorite('images', 'album/001.jpg');
    const correct = path.join(other, 'different.jpg');
    await fs.copyFile(image.path, correct);
    await fs.unlink(image.path);
    await fs.writeFile(image.path, 'wrong');
    await fs.writeFile(path.join(other, '001.jpg'), 'wrong');
    await fs.symlink(source, path.join(other, 'outside'));

    const plan = await repair.plan({ scopePath: other });
    expect(plan.items[0]).toMatchObject({
      status: 'verified', candidates: [{ path: correct, reason: '内容指纹完全一致' }]
    });
    const result = await repair.commit({ planId: plan.planId, selections: [choose(plan.items[0])] });
    expect(result).toMatchObject({ success: true, appliedCount: 1 });
    expect(state.images[0]).toMatchObject({ path: correct, id: image.id, addedAt: image.addedAt });
    expect(state.images[0]).not.toHaveProperty('sourceId');

    const added = { id: 'new-favorite', path: path.join(source, 'new.jpg') };
    state.images.push(added);
    state.version += 1;
    expect(await repair.undo({ batchId: result.batchId })).toMatchObject({
      success: true, restoredCount: 1, skippedCount: 0
    });
    expect(state.images).toEqual([image, added]);
  });

  test('reports hash duplicates as review and rejects a one-to-many target binding', async () => {
    const first = await favorite('images', 'a/001.jpg');
    const second = await favorite('images', 'b/001.jpg');
    await fs.unlink(first.path);
    await fs.unlink(second.path);
    await fs.writeFile(path.join(other, 'one.jpg'), 'first');
    await fs.writeFile(path.join(other, 'two.jpg'), 'first');

    const plan = await repair.plan({ scopePath: other });
    expect(plan.items.map((item) => item.status)).toEqual(['review', 'review']);
    expect(plan.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ candidates: expect.arrayContaining([
        expect.objectContaining({ verified: false, reason: '内容一致，但存在多个副本，请确认' })
      ]) })
    ]));
    expect(await repair.commit({ planId: plan.planId, selections: plan.items.map((item) => choose(item)) }))
      .toMatchObject({ success: false, error: expect.stringContaining('同一个目标') });
    expect(state.images).toEqual([first, second]);

    expect(await repair.commit({ planId: plan.planId, selections: [
      choose(plan.items[0]), choose(plan.items[1], plan.items[1].candidates[1])
    ] })).toMatchObject({ success: true, appliedCount: 2 });
    expect(new Set(state.images.map(({ path: filePath }) => filePath)).size).toBe(2);
  });

  test('does not preselect two broken favorites for one candidate', async () => {
    const first = await favorite('images', 'a/001.jpg');
    const second = await favorite('images', 'b/001.jpg');
    await fs.unlink(first.path);
    await fs.unlink(second.path);
    await fs.writeFile(path.join(other, 'only.jpg'), 'first');

    const plan = await repair.plan({ scopePath: other });
    expect(plan.items.map((item) => item.status)).toEqual(['review', 'review']);
    for (const item of plan.items) {
      expect(item.candidates[0]).toMatchObject({ verified: false, reason: expect.stringContaining('多条收藏') });
    }
  });

  test('does not generate a repair binding for an ambiguous legacy ID', async () => {
    const first = await favorite('images', 'a/001.jpg');
    const second = await favorite('images', 'b/001.jpg');
    second.id = first.id;
    await fs.rename(first.path, path.join(other, 'renamed.jpg'));

    const plan = await repair.plan({ scopePath: other });
    expect(plan.items).toEqual([expect.objectContaining({
      status: 'unresolved', candidates: [], reason: expect.stringContaining('旧编号重复')
    })]);
    expect(state.images).toEqual([first, second]);
  });

  test('can undo a legacy repair even if identity was backfilled after the commit', async () => {
    const image = await favorite('images', 'a/001.jpg');
    delete image.identity;
    await fs.unlink(image.path);
    await fs.writeFile(path.join(other, '001.jpg'), 'first');
    const plan = await repair.plan({ scopePath: other });
    const result = await repair.commit({ planId: plan.planId, selections: [choose(plan.items[0])] });
    const identity = await captureFavoriteIdentity('images', state.images[0], []);
    state.images[0].identity = identity;
    state.version += 1;

    expect(await repair.undo({ batchId: result.batchId })).toMatchObject({
      success: true, restoredCount: 1, skippedCount: 0
    });
    expect(state.images[0]).toEqual({ ...image, identity });
  });

  test('a confirmed partial album becomes available and re-materializes its cover', async () => {
    const album = await favorite('albums', 'album');
    album.previewImagePath = path.join(album.path, 'cover.jpg');
    for (const [name, content] of [['cover.jpg', 'first'], ['one.jpg', 'second'], ['two.jpg', 'third']]) {
      await fs.writeFile(path.join(album.path, name), content);
    }
    album.identity = await captureFavoriteIdentity('albums', album);
    expect(album.identity.samples).toHaveLength(2);
    const moved = path.join(other, 'album-copy');
    await fs.mkdir(moved);
    await fs.copyFile(path.join(album.path, 'cover.jpg'), path.join(moved, 'cover.jpg'));
    await fs.copyFile(path.join(album.path, 'one.jpg'), path.join(moved, 'one.jpg'));
    await fs.rm(album.path, { recursive: true });

    const plan = await repair.plan({ scopePath: other });
    expect(plan.items[0]).toMatchObject({ status: 'review', candidates: [
      { path: moved, verified: false, reason: expect.stringContaining('1/2') }
    ] });
    const result = await repair.commit({ planId: plan.planId, selections: [choose(plan.items[0])] });
    expect(result).toMatchObject({ success: true, appliedCount: 1 });
    expect(state.albums[0]).toMatchObject({
      previewImagePath: path.join(moved, 'cover.jpg'), previewRelativePaths: ['cover.jpg'],
      identity: { samples: album.identity.samples }
    });
    expect(await inspectFavorite('albums', state.albums[0], [])).toMatchObject({ status: 'available', path: moved });
    expect(await repair.undo({ batchId: result.batchId })).toMatchObject({ restoredCount: 1 });
    expect(state.albums).toEqual([album]);
  });

  test('rejects an old plan after a version change and a fresh plan after candidate contents change', async () => {
    const image = await favorite('images', 'a/001.jpg');
    const moved = path.join(other, 'new.jpg');
    await fs.rename(image.path, moved);
    const stale = await repair.plan({ scopePath: other });
    state.version += 1;
    expect(await repair.commit({ planId: stale.planId, selections: [choose(stale.items[0])] }))
      .toMatchObject({ success: false, conflict: true });

    const current = await repair.plan({ scopePath: other });
    await fs.writeFile(moved, 'wrong');
    expect(await repair.commit({ planId: current.planId, selections: [choose(current.items[0])] }))
      .toMatchObject({ success: false });
    expect(state.images[0]).toEqual(image);
  });

  test('rechecks hash uniqueness if another copy appears after preview', async () => {
    const image = await favorite('images', 'a/001.jpg');
    await fs.copyFile(image.path, path.join(other, 'copy.jpg'));
    await fs.unlink(image.path);
    const plan = await repair.plan({ scopePath: other });
    expect(plan.items[0].status).toBe('verified');
    await fs.copyFile(path.join(other, 'copy.jpg'), path.join(other, 'another-copy.jpg'));

    expect(await repair.commit({ planId: plan.planId, selections: [choose(plan.items[0])] }))
      .toMatchObject({ success: false, error: expect.stringContaining('唯一') });
    expect(state.images[0]).toEqual(image);
  });

  test('never offers a repair for an offline source, even when an exact copy is selected', async () => {
    const image = await favorite('images', 'a/001.jpg');
    await fs.copyFile(image.path, path.join(other, 'copy.jpg'));
    await fs.rename(source, source + '-offline');

    expect(await repair.plan({ scopePath: other })).toMatchObject({ items: [] });
  });

  test('verifies physical Cos set metadata and leaves multiple copies to the user', async () => {
    const album = await favorite('albums', 'cos-album', { cosSetId: 'same-id' });
    await fs.rmdir(album.path);
    const a = path.join(other, 'a');
    const b = path.join(other, 'b');
    const stale = path.join(other, 'stale');
    for (const [location, id] of [[a, 'same-id'], [stale, 'unrelated-id']]) {
      await fs.mkdir(location);
      await fs.writeFile(path.join(location, 'cosset.json'), JSON.stringify({ schema: 'cosset/1', id }));
    }

    cosPaths = [a, stale];
    const single = await repair.plan({});
    expect(single.items[0]).toMatchObject({ status: 'verified', candidates: [{ path: a, verified: true }] });

    await fs.mkdir(b);
    await fs.writeFile(path.join(b, 'cosset.json'), JSON.stringify({ schema: 'cosset/1', id: 'same-id' }));
    cosPaths = [a, b, stale];
    const multiple = await repair.plan({});
    expect(multiple.items[0]).toMatchObject({ status: 'review' });
    expect(multiple.items[0].candidates.map((candidate) => candidate.path)).toEqual([a, b]);
  });

  test('offers name-only legacy matches and native direct selection only as review', async () => {
    const image = await favorite('images', 'a/001.jpg');
    delete image.identity;
    await fs.unlink(image.path);
    const sameName = path.join(other, '001.jpg');
    const explicit = path.join(other, 'unrelated.jpg');
    await fs.writeFile(sameName, 'first');
    await fs.writeFile(explicit, 'first');

    const batch = await repair.plan({ scopePath: other });
    expect(batch.items[0]).toMatchObject({ status: 'review', candidates: [{ path: sameName, verified: false }] });
    const single = await repair.plan({ collection: 'images', id: image.id, targetPath: explicit });
    expect(single.items[0]).toMatchObject({ status: 'review', candidates: [{ path: explicit, verified: false }] });
  });
});
