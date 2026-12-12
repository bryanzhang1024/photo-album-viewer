/** @jest-environment node */
const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const { createImageMoveService, isCosMoveDirectory } = require('../../../src/main/services/ImageMoveService');

let base, from, to;
const source = { sourceId: 'source', relativePath: '' };
const target = { sourceId: 'target', relativePath: '' };
const client = {};
const failure = code => Object.assign(new Error(code), { code });

beforeEach(async () => {
  base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pav-move-test-')));
  from = path.join(base, 'from');
  to = path.join(base, 'to');
  await Promise.all([fs.mkdir(from), fs.mkdir(to)]);
});
afterEach(() => fs.rm(base, { recursive: true, force: true }));

function service(options = {}) {
  return createImageMoveService({
    getSourceRoot: async id => ({ rootPath: { source: from, target: to, alias: path.join(base, 'alias') }[id] }),
    isApproved: async () => true,
    isManaged: dir => isCosMoveDirectory(dir),
    isImage: name => name.endsWith('.jpg'),
    ...options
  });
}
async function photo(dir, name, contents = name) {
  const file = path.join(dir, name);
  await fs.writeFile(file, contents);
  const { size, mtimeMs, ino, dev } = await fs.stat(file);
  return { name, size, mtimeMs, ino, dev };
}
async function prepare(move, images, destination = target, origin = source) {
  const { ticket } = await move.begin(client, origin, images);
  const preview = await move.preview(client, ticket, destination);
  return { ticket, ...preview };
}

test('moves a batch, skips same names, then moves in the reverse direction', async () => {
  const move = service();
  const a = await photo(from, 'a.jpg');
  const b = await photo(from, 'b.jpg');
  const existing = await photo(to, 'b.jpg', 'existing');
  const { ticket, plan } = await prepare(move, [a, b]);
  const result = await move.commit(client, ticket, plan);
  expect(result.moved.map(item => item.fromName)).toEqual(['a.jpg']);
  expect(result.skipped).toMatchObject([{ name: 'b.jpg', code: 'EEXIST' }]);
  expect(await fs.readFile(path.join(to, 'b.jpg'), 'utf8')).toBe('existing');
  const reverse = await prepare(move, [existing], source, target);
  expect((await move.commit(client, reverse.ticket, reverse.plan, { chooseConflict: async () => 'keep' })).moved)
    .toMatchObject([{ toName: 'b (2).jpg' }]);
  expect(await fs.readdir(from)).toEqual(['b (2).jpg', 'b.jpg']);
});

test('requires one confirmation for EXDEV, verifies the copy and preserves mtime', async () => {
  const move = service({ fsApi: { ...fs, async link(a, b) {
    if (path.dirname(a) === from && path.dirname(b) === to) throw failure('EXDEV');
    return fs.link(a, b);
  } } });
  const images = [await photo(from, 'a.jpg'), await photo(from, 'b.jpg')];
  const { ticket, plan } = await prepare(move, images);
  const confirmCross = jest.fn(async () => true);
  const result = await move.commit(client, ticket, plan, { confirmCross });
  expect(result.moved).toHaveLength(2);
  expect(confirmCross).toHaveBeenCalledTimes(1);
  expect(await fs.readdir(from)).toEqual([]);
  expect(await fs.readdir(to)).toEqual(['a.jpg', 'b.jpg']);
  expect((await fs.stat(path.join(to, 'a.jpg'))).mtimeMs).toBeCloseTo(images[0].mtimeMs, 1);
});

test.each(['EACCES', 'ENOSPC', 'corrupt'])('preserves the source and cleans target artifacts on %s', async error => {
  let failedOnce = false;
  const move = service({ fsApi: {
    ...fs,
    async link(a, b) {
      if (path.dirname(a) === from && path.dirname(b) === to) throw failure('EXDEV');
      return fs.link(a, b);
    },
    async copyFile(a, b, mode) {
      if (error === 'ENOSPC') throw failure(error);
      await fs.copyFile(a, b, mode);
      if (error === 'corrupt') await fs.writeFile(b, 'WRONG');
    },
    async unlink(file) {
      if (error === 'EACCES' && !failedOnce && path.dirname(path.dirname(file)) === from
        && path.basename(file) === 'held') {
        failedOnce = true;
        throw failure(error);
      }
      return fs.unlink(file);
    }
  } });
  const { ticket, plan } = await prepare(move, [await photo(from, 'a.jpg', 'right')]);
  const result = await move.commit(client, ticket, plan, { confirmCross: async () => true });
  expect(result.moved).toEqual([]);
  expect(await fs.readdir(to)).toEqual([]);
  expect(await fs.readFile(path.join(from, 'a.jpg'), 'utf8')).toBe('right');
});

test('blocks same physical directory, Cos descendants and stale drag tickets', async () => {
  await fs.symlink(from, path.join(base, 'alias'));
  const move = service();
  const a = await photo(from, 'a.jpg');
  expect((await prepare(move, [a], { sourceId: 'alias', relativePath: '' })).error).toMatch(/同一个/);
  await fs.writeFile(path.join(to, 'cosset.json'), '{}');
  await fs.mkdir(path.join(to, 'nested'));
  expect((await prepare(move, [a], { ...target, relativePath: 'nested' })).error).toMatch(/Cos/);
  await fs.unlink(path.join(to, 'cosset.json'));
  const first = await prepare(move, [a]);
  await prepare(move, [a]);
  expect((await move.commit(client, first.ticket, first.plan)).error).toMatch(/过期/);
  expect(await fs.readdir(from)).toEqual(['a.jpg']);
});

test('undo is identity checked and never overwrites an occupied original name', async () => {
  const move = service();
  const images = await Promise.all(['a.jpg', 'b.jpg', 'c.jpg'].map(name => photo(from, name)));
  const { ticket, plan } = await prepare(move, images);
  const result = await move.commit(client, ticket, plan);
  await photo(from, 'a.jpg', 'other');
  await photo(to, 'b.jpg', 'modified');
  const undo = await move.undo(client, result.operation);
  expect(undo.moved).toMatchObject([{ toName: 'c.jpg' }]);
  expect(undo.skipped.map(item => item.code)).toEqual(['EEXIST', 'CHANGED']);
  expect(await fs.readFile(path.join(from, 'a.jpg'), 'utf8')).toBe('other');
  expect(await fs.readFile(path.join(to, 'b.jpg'), 'utf8')).toBe('modified');
});

test('checks the source version and locks the physical target captured at preview', async () => {
  const move = service();
  const { ticket, plan } = await prepare(move, [await photo(from, 'a.jpg')]);
  await fs.rename(to, to + '-old');
  await fs.mkdir(to);
  expect((await move.commit(client, ticket, plan)).error).toMatch(/目录已变化/);
  const next = await prepare(move, [await photo(from, 'a.jpg')]);
  await photo(from, 'a.jpg', 'changed');
  expect((await move.commit(client, next.ticket, next.plan)).skipped).toMatchObject([{ code: 'CHANGED' }]);
});

test('cross-volume cancellation, stale tokens and unregistered sources never touch photos', async () => {
  const confirmCross = jest.fn(async () => false);
  let time = 0;
  const move = service({
    now: () => time,
    fsApi: { ...fs, async link() { throw failure('EXDEV'); } }
  });
  const image = await photo(from, 'a.jpg');
  const { ticket, plan } = await prepare(move, [image]);
  expect((await move.commit({}, ticket, plan)).code).toBe('EXPIRED');
  const cancelled = await move.commit(client, ticket, plan, { confirmCross });
  expect(cancelled.skipped).toMatchObject([{ code: 'CANCELLED' }]);
  expect(confirmCross).toHaveBeenCalledTimes(1);
  const expiring = await prepare(move, [image]);
  time += 120_001;
  expect((await move.commit(client, expiring.ticket, expiring.plan)).code).toBe('EXPIRED');
  expect((await move.begin(client, { sourceId: 'unregistered', relativePath: '' }, [image])).code).toBe('OFFLINE');
  expect(await fs.readdir(from)).toEqual(['a.jpg']);
  expect(await fs.readdir(to)).toEqual([]);
});

test('rejects a symlink path outside the source and accepts independent 400 material', async () => {
  const move = service();
  await fs.symlink(to, path.join(from, 'outside'));
  const image = await photo(to, 'a.jpg');
  expect((await move.begin(client, { ...source, relativePath: 'outside' }, [image])).code).toBe('DENIED');
  const independent = path.join(from, '400');
  await fs.mkdir(independent);
  const material = await photo(independent, 'b.jpg');
  const { ticket, plan } = await prepare(move, [material], target, { ...source, relativePath: '400' });
  expect((await move.commit(client, ticket, plan)).moved).toMatchObject([{ toName: 'b.jpg' }]);
});

test('a favorite write failure does not undo the filesystem move and retry reuses captured records', async () => {
  const favorite = { id: 'liked' };
  const rebindFavorites = jest.fn()
    .mockRejectedValueOnce(failure('EACCES')).mockResolvedValue(undefined);
  const move = service({ captureFavorites: async () => [favorite], rebindFavorites });
  const { ticket, plan } = await prepare(move, [await photo(from, 'a.jpg')]);
  const result = await move.commit(client, ticket, plan);
  expect(result).toMatchObject({ moved: [{ toName: 'a.jpg' }], favoritesPending: 1 });
  expect(await fs.readdir(from)).toEqual([]);
  expect(await move.retryFavorites(client, result.operation)).toEqual({ favoritesPending: 0 });
  expect(rebindFavorites).toHaveBeenLastCalledWith([favorite], expect.objectContaining({
    path: path.join(to, 'a.jpg'), sourceId: 'target', relativePath: 'a.jpg'
  }));
});

test('move undo expires after two minutes while favorite retry remains available', async () => {
  let time = 0;
  const favorite = { id: 'liked' };
  const rebindFavorites = jest.fn().mockRejectedValue(failure('EACCES'));
  const move = service({ now: () => time, captureFavorites: async () => [favorite], rebindFavorites });
  const { ticket, plan } = await prepare(move, [await photo(from, 'a.jpg')]);
  const result = await move.commit(client, ticket, plan);
  expect(result.operation).toBeTruthy();
  time = 120_000;
  expect(await move.undo(client, result.operation)).toMatchObject({ code: 'UNDO_EXPIRED', error: '这次移动的撤销已过期' });
  expect(await move.retryFavorites(client, result.operation)).toEqual({ favoritesPending: 1 });
});


test('does not delete an external replacement that arrives immediately before source removal', async () => {
  const original = path.join(from, 'a.jpg');
  const backup = path.join(from, 'a-external-backup.jpg');
  const move = service({ fsApi: {
    ...fs,
    async rename(file, destination) {
      if (file === original) {
        await fs.rename(original, backup);
        await fs.writeFile(original, 'replacement');
      }
      return fs.rename(file, destination);
    },
    async unlink(file) {
      // Model a replacement at the destructive boundary in a path-unlink implementation.
      if (file === original) {
        await fs.rename(original, backup);
        await fs.writeFile(original, 'replacement');
      }
      return fs.unlink(file);
    }
  } });
  const { ticket, plan } = await prepare(move, [await photo(from, 'a.jpg', 'original')]);
  const result = await move.commit(client, ticket, plan);
  expect(result.moved).toEqual([]);
  expect(result.skipped).toMatchObject([{ code: 'CHANGED' }]);
  expect(await fs.readFile(original, 'utf8')).toBe('replacement');
  expect(await fs.readFile(backup, 'utf8')).toBe('original');
});
