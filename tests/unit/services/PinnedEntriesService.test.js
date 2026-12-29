/** @jest-environment node */

const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const { PinnedEntriesService } = require('../../../src/main/services/PinnedEntriesService');
const { createSourceRootService } = require('../../../src/main/services/SourceRootService');

let root;
let folder;
let replacement;
let source;
let sourceRoots;
let filePath;
let service;
let publish;

async function mutate(revision, action, input = {}) {
  return service.mutate({ revision, action, ...input });
}

function target(relativePath = 'album') {
  return {
    kind: 'folder', sourceId: source.sourceId, sourceGeneration: source.sourceGeneration, relativePath
  };
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'pav-pins-'));
  const sourcePath = path.join(root, 'library');
  folder = path.join(sourcePath, 'album');
  replacement = path.join(root, 'replacement', 'album');
  await fs.mkdir(folder, { recursive: true });
  await fs.mkdir(replacement, { recursive: true });
  sourceRoots = createSourceRootService({ registryPath: path.join(root, 'sources.json') });
  ({ source } = await sourceRoots.saveSourceRoot({ sourceId: null, rootPath: sourcePath, label: null }));
  filePath = path.join(root, 'pinned-entries.json');
  publish = jest.fn();
  service = new PinnedEntriesService({ filePath, sourceRoots, publish });
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

test('deduplicates stable targets and atomically reloads only canonical entry data', async () => {
  const first = await mutate(0, 'add', { target: { ...target(), origin: { queue: [1] } } });
  const [entry] = first.snapshot.entries;
  expect(entry).toMatchObject({ available: true, absolutePath: folder, target: target() });
  expect(first.snapshot.revision).toBe(1);
  expect((await mutate(1, 'add', { target: target() })).snapshot).toEqual(first.snapshot);
  expect(publish).toHaveBeenCalledTimes(1);
  const saved = JSON.parse(await fs.readFile(filePath, 'utf8'));
  expect(saved).toEqual({
    schemaVersion: 1, revision: 1,
    entries: [{ id: entry.id, target: target(), labelHint: { title: 'album', path: folder } }]
  });
  expect(await new PinnedEntriesService({ filePath, sourceRoots }).list()).toEqual(first.snapshot);
  await expect(mutate(1, 'remove', { id: entry.id })).resolves.toEqual({
    ok: true, snapshot: { revision: 2, entries: [] }
  });
  expect((await sourceRoots.listSourceRoots()).map(item => item.rootPath)).toEqual([path.dirname(folder)]);
});

test('serializes concurrent reorders, rejects stale revisions and incomplete permutations', async () => {
  const favorites = { kind: 'favorites' };
  const cos = { kind: 'cos-sets', viewKind: 'characters', entityId: 'character:one' };
  await mutate(0, 'add', { target: favorites });
  const second = await mutate(1, 'add', { target: cos });
  const ids = second.snapshot.entries.map(entry => entry.id);
  await expect(mutate(2, 'reorder', { ids: [ids[0], ids[0]] })).rejects.toThrow('顺序无效');
  const [reordered, stale] = await Promise.all([
    mutate(2, 'reorder', { ids: [...ids].reverse() }),
    mutate(2, 'remove', { id: ids[0] })
  ]);
  expect(reordered.snapshot.entries.map(entry => entry.target)).toEqual([cos, favorites]);
  expect(stale).toMatchObject({ ok: false, snapshot: reordered.snapshot });
  expect(publish.mock.calls.map(([snapshot]) => snapshot.revision)).toEqual([1, 2, 3]);
});

test('failed atomic rename does not expose a revision, leave a temp file or prevent retry', async () => {
  const rename = jest.fn().mockRejectedValueOnce(new Error('rename failed')).mockImplementation(fs.rename);
  service = new PinnedEntriesService({ filePath, sourceRoots, fsApi: { ...fs, rename }, publish });
  const input = { target: { kind: 'roots' } };
  await expect(mutate(0, 'add', input)).rejects.toThrow('rename failed');
  expect(await service.list()).toEqual({ revision: 0, entries: [] });
  expect(publish).not.toHaveBeenCalled();
  expect((await fs.readdir(root)).filter(name => name.startsWith('pinned'))).toEqual([]);
  await expect(mutate(0, 'add', input)).resolves.toMatchObject({ ok: true, snapshot: { revision: 1 } });
  expect(rename).toHaveBeenLastCalledWith(expect.stringMatching(/\.tmp$/), filePath);
});

test('retains disconnected or changed-generation entries and relinks explicitly without adding a source', async () => {
  const { snapshot } = await mutate(0, 'add', { target: target() });
  const [{ id }] = snapshot.entries;
  await fs.rmdir(folder);
  expect((await service.list()).entries[0]).toMatchObject({ id, available: false, absolutePath: null });
  await fs.mkdir(folder);
  expect((await service.list()).entries[0].available).toBe(true);

  const { source: relocated } = await sourceRoots.saveSourceRoot({
    sourceId: source.sourceId, rootPath: path.dirname(replacement), label: null
  });
  expect((await service.list()).entries[0].available).toBe(false);
  await sourceRoots.removeSourceRoot(relocated.sourceId);
  expect((await service.list()).entries[0]).toMatchObject({ id, available: false });
  await expect(mutate(1, 'relink', { id, absolutePath: replacement })).rejects.toThrow('已注册');
  const { source: newSource } = await sourceRoots.saveSourceRoot({
    sourceId: null, rootPath: path.dirname(replacement), label: null
  });
  const result = await mutate(1, 'relink', { id, absolutePath: replacement });
  expect(result.snapshot.entries).toEqual([expect.objectContaining({
    id, available: true, absolutePath: replacement,
    target: { ...target(), sourceId: newSource.sourceId, sourceGeneration: newSource.sourceGeneration }
  })]);
  expect(await sourceRoots.listSourceRoots()).toEqual([newSource]);
});

test('refuses to pin a traversal, a file or a symlink outside the source', async () => {
  await fs.symlink(replacement, path.join(path.dirname(folder), 'external-album'));
  await fs.writeFile(path.join(path.dirname(folder), 'not-a-folder'), '');
  for (const relativePath of ['../replacement', 'external-album', 'not-a-folder']) {
    await expect(mutate(0, 'add', { target: target(relativePath) })).rejects.toThrow();
  }
  expect((await service.list()).entries).toEqual([]);
});
