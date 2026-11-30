/** @jest-environment node */

const crypto = require('crypto');
const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const {
  captureFavoriteIdentity,
  fingerprintContainedFile,
  inspectFavorite,
  sameObject
} = require('../../../src/main/services/FavoriteIdentity');

const hash = (text) => crypto.createHash('sha256').update(text).digest('hex');
const sourceId = 'src_04cea8b4-2045-4f92-b529-d965a6a8e795';

let fixture;

beforeEach(async () => {
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'pav-identity-'));
});

afterEach(async () => {
  await fs.rm(fixture, { recursive: true, force: true });
});

async function put(relativePath, contents) {
  const filename = path.join(fixture, relativePath);
  await fs.mkdir(path.dirname(filename), { recursive: true });
  await fs.writeFile(filename, contents);
  return filename;
}

test('captures a legacy image without changing its existing fields or trusting a conflicting recorded size', async () => {
  const filename = await put('source/album/sub/001.jpg', 'abc');
  const albumPath = path.join(fixture, 'source/album');
  const rootPath = path.join(fixture, 'source');
  const sources = [{ sourceId, rootPath }];
  const item = { id: 'image_7', path: filename, albumPath, size: 3, addedAt: 7, cosSetId: 'set-9' };
  const identity = await captureFavoriteIdentity('images', item, sources);

  expect(item).not.toHaveProperty('identity');
  expect(identity).toMatchObject({
    schemaVersion: 1,
    type: 'file',
    location: { path: filename, rootPath, sourceId, relativePath: 'album/sub/001.jpg' },
    dev: expect.any(Number),
    ino: expect.any(Number),
    birthtimeMs: expect.any(Number),
    sha256: hash('abc'),
    size: 3,
    cosSetId: 'set-9',
    albumLocation: { path: albumPath, sourceId, relativePath: 'album', type: 'directory' },
    albumRelativePath: 'sub/001.jpg'
  });
  expect(sameObject(identity.albumLocation, await fs.stat(albumPath), 'directory')).toBe(true);
  expect(await captureFavoriteIdentity('images', { ...item, size: 30 }, sources)).toBeNull();
});

test('distinguishes an unavailable registered source from a missing target and a readable target', async () => {
  const filename = await put('source/album/001.jpg', 'abc');
  const rootPath = path.join(fixture, 'source');
  const item = { path: filename, sourceId, relativePath: 'album/001.jpg' };
  const sources = [{ sourceId, rootPath }];

  expect(await inspectFavorite('images', item, sources)).toMatchObject({ status: 'available', path: filename });
  await fs.unlink(filename);
  expect(await inspectFavorite('images', item, sources)).toMatchObject({ status: 'missing' });
  await fs.mkdir(filename);
  expect(await inspectFavorite('images', item, sources)).toMatchObject({ status: 'missing', reason: 'wrong-type' });
  await fs.rename(rootPath, path.join(fixture, 'unmounted-source'));
  expect(await inspectFavorite('images', item, sources)).toMatchObject({ status: 'offline', reason: 'volume-unavailable' });
});

const canTestPermissions = process.platform !== 'win32' && process.getuid?.() !== 0;
const testPermissions = canTestPermissions ? test : test.skip;
testPermissions('does not report a permission-denied source as missing', async () => {
  const rootPath = path.join(fixture, 'source');
  await put('source/album/001.jpg', 'abc');
  await fs.chmod(rootPath, 0o000);
  try {
    expect(await inspectFavorite('images', {
      path: path.join(rootPath, 'absent.jpg')
    }, [{ sourceId, rootPath }])).toMatchObject({ status: 'offline', reason: 'unreadable' });
  } finally {
    await fs.chmod(rootPath, 0o700);
  }
});

test('chooses a corroborated legacy path over an unrelated materialized file without overwriting either address', async () => {
  const oldPath = await put('old/album/001.jpg', 'abc');
  const materialized = await put('new/album/001.jpg', 'xyz');
  const legacy = { path: oldPath, sourceId, relativePath: 'album/001.jpg', size: 3 };
  const identity = await captureFavoriteIdentity('images', legacy, [{ sourceId, rootPath: path.join(fixture, 'old') }]);
  const sources = [{ sourceId, rootPath: path.join(fixture, 'new') }];

  expect(await inspectFavorite('images', legacy, sources)).toMatchObject({
    status: 'missing', reason: 'location-conflict'
  });
  expect(await inspectFavorite('images', { ...legacy, identity }, sources)).toMatchObject({
    status: 'available', path: oldPath
  });
  await fs.unlink(oldPath);
  expect(await inspectFavorite('images', { ...legacy, identity }, sources)).toMatchObject({
    status: 'missing', reason: 'identity-conflict'
  });
  await fs.writeFile(materialized, 'abc');
  expect(await inspectFavorite('images', { ...legacy, identity }, sources)).toMatchObject({
    status: 'available', path: materialized
  });
  expect(legacy.path).toBe(oldPath);
});

test('does not bless an unverified materialized location when the legacy path no longer exists', async () => {
  const filename = await put('new/album/001.jpg', 'abc');
  const legacy = { path: path.join(fixture, 'old/album/001.jpg'), sourceId, relativePath: 'album/001.jpg' };
  const sources = [{ sourceId, rootPath: path.join(fixture, 'new') }];

  expect(await inspectFavorite('images', legacy, sources)).toMatchObject({
    status: 'available', path: filename, reason: 'materialized-location'
  });
  expect(await captureFavoriteIdentity('images', legacy, sources)).toBeNull();
});

test('detects equal-size replacement content at the original address', async () => {
  const filename = await put('album/001.jpg', 'abc');
  const item = { path: filename, size: 3 };
  const identity = await captureFavoriteIdentity('images', item);
  await fs.writeFile(filename, 'xyz');

  expect(await inspectFavorite('images', { ...item, identity })).toMatchObject({
    status: 'missing', reason: 'identity-conflict'
  });
});

test('samples dispersed distinct album content but not cover photos', async () => {
  const cover = await put('set/000.jpg', 'cover');
  const filenames = await Promise.all(Array.from({ length: 15 }, (_, index) => (
    put(`set/chapter-${Math.floor(index / 5)}/${index + 100}.jpg`, `content-${index % 12}`)
  )));
  const identity = await captureFavoriteIdentity('albums', {
    path: path.join(fixture, 'set'), previewImagePath: cover, cosSetId: 'cos-9'
  });

  expect(identity).toMatchObject({ schemaVersion: 1, type: 'directory', cosSetId: 'cos-9' });
  expect(identity.samples).toHaveLength(6);
  expect(new Set(identity.samples.map((sample) => sample.sha256)).size).toBe(6);
  expect(new Set(identity.samples.map((sample) => sample.relativePath.split('/')[0])).size).toBe(3);
  for (const sample of identity.samples) {
    const samplePath = path.join(fixture, 'set', sample.relativePath);
    expect(filenames).toContain(samplePath);
    expect(sample.sha256).toBe(hash(await fs.readFile(samplePath)));
  }
  expect(identity.samples.some((sample) => sample.sha256 === hash('cover'))).toBe(false);
});

test('records only a few direct children as lightweight folder hints', async () => {
  await Promise.all(Array.from({ length: 12 }, (_, index) => put(`folder/sub-${index}/nested.jpg`, 'abc')));
  await put('folder/direct.jpg', 'abc');
  const folder = { path: path.join(fixture, 'folder') };
  const identity = await captureFavoriteIdentity('folders', folder);

  expect(identity.children.length).toBeGreaterThan(0);
  expect(identity.children.length).toBeLessThanOrEqual(6);
  expect(identity.children.every((entry) => !entry.name.includes('/') && !('sha256' in entry))).toBe(true);
});

test('does not fingerprint an album sample outside the folder via a symlink', async () => {
  const target = await put('outside/photo.jpg', 'abc');
  const album = path.join(fixture, 'set');
  await fs.mkdir(album);
  await fs.symlink(target, path.join(album, 'photo.jpg'));

  expect(await fingerprintContainedFile(album, 'photo.jpg')).toBeNull();
  expect(await fingerprintContainedFile(album, '../outside/photo.jpg')).toBeNull();
});

test('honors a confirmed new album location without requiring all historic samples there', async () => {
  await put('old/album/1.jpg', 'first');
  await put('old/album/2.jpg', 'second');
  const oldPath = path.join(fixture, 'old/album');
  const identity = await captureFavoriteIdentity('albums', { path: oldPath });
  await put('new/album/1.jpg', 'first');
  const newPath = path.join(fixture, 'new/album');
  const { dev, ino, birthtimeMs } = await fs.stat(newPath);

  expect(await inspectFavorite('albums', {
    path: newPath,
    identity: { ...identity, location: { path: newPath, type: 'directory', dev, ino, birthtimeMs } }
  })).toMatchObject({ status: 'available', path: newPath });
});

test('does not backfill a legacy Cos album at a location now belonging to a different set', async () => {
  await put('set/cosset.json', JSON.stringify({ schema: 'cosset/1', id: 'other' }));
  await put('set/photo.jpg', 'sample');
  const item = { path: path.join(fixture, 'set'), cosSetId: 'original' };

  expect(await inspectFavorite('albums', item)).toMatchObject({ status: 'missing', reason: 'identity-conflict' });
  expect(await captureFavoriteIdentity('albums', item)).toBeNull();
});
