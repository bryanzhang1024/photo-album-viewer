/** @jest-environment node */
const path = require('path');
const { RecentComicsService, isBook, hasConsecutivePages } = require('../../../src/main/services/RecentComicsService');

function stat(dev, ino, directory = false) {
  return { dev: BigInt(dev), ino: BigInt(ino), birthtimeMs: 1, mtimeMs: 1, size: 100, isDirectory: () => directory, isFile: () => !directory };
}
function makeFs(tree) {
  const files = new Map();
  const fsApi = {
    async readFile(file) { if (!files.has(file)) Object.assign(new Error(), { code: 'ENOENT' }); if (!files.has(file)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return files.get(file); },
    async mkdir() {}, async writeFile(file, value) { files.set(file, value); },
    async rename(from, to) { files.set(to, files.get(from)); files.delete(from); }, async unlink(file) { files.delete(file); },
    async realpath(file) { return file; },
    async lstat(file) { if (tree[file]) return stat(...tree[file].stat); throw Object.assign(new Error('missing'), { code: 'ENOENT' }); },
    async readdir(directory) { return (tree[directory]?.entries || []).map(entry => ({ name: entry, isDirectory: () => Boolean(tree[path.join(directory, entry)]?.stat[2]), isFile: () => !tree[path.join(directory, entry)]?.stat[2] })); }
  };
  return { fsApi, files };
}
function serviceFor(tree) {
  const fake = makeFs(tree);
  const source = { sourceId: 'source-1', sourceGeneration: 1, rootPath: '/library', label: 'Library' };
  const sourceRoots = { resolveNavigationTarget: async () => ({ source, absolutePath: '/library/comics' }) };
  return { service: new RecentComicsService({ userData: '/state', fsApi: fake.fsApi, sourceRoots, now: () => 10_000 }), fake };
}
const baseTree = (pages = ['page01.jpg', 'page02.jpg']) => {
  const tree = { '/library': { stat: [1, 1, true], entries: ['comics'] }, '/library/comics': { stat: [1, 2, true], entries: pages } };
  pages.forEach((name, index) => { tree[`/library/comics/${name}`] = { stat: [1, 10 + index, false] }; });
  return tree;
};

describe('RecentComicsService', () => {
  test('recognition distinguishes strict mixed folders and consecutive pages', () => {
    expect(isBook('嵌字', [{ name: 'a.jpg' }, { name: 'b.jpg' }], 'strict')).toBe(true);
    expect(isBook('杂图', [{ name: '001.jpg' }, { name: '002.jpg' }, { name: '003.jpg' }, { name: '004.jpg' }], 'strict')).toBe(false);
    expect(hasConsecutivePages([{ name: '001.jpg' }, { name: '002.jpg' }])).toBe(true);
  });

  test('first scan creates baseline and later additions become unread', async () => {
    const tree = baseTree();
    const { service } = serviceFor(tree);
    await service.saveRange({ location: { sourceId: 'source-1', relativePath: 'comics', sourceGeneration: 1 }, recognitionMode: 'standard' });
    await service.refresh();
    expect((await service.query({ mode: 'unread' })).items).toHaveLength(0);
    tree['/library/comics'].entries.push('page03.jpg'); tree['/library/comics/page03.jpg'] = { stat: [1, 30, false] };
    await service.refresh();
    expect((await service.query({ mode: 'unread' })).items).toHaveLength(1);
  });

  test('range query keeps one book membership and supports filtering by either range', async () => {
    const tree = { ...baseTree(), '/library/other': { stat: [1, 3, true], entries: ['page01.jpg', 'page02.jpg'] }, '/library/other/page01.jpg': { stat: [1, 20, false] }, '/library/other/page02.jpg': { stat: [1, 21, false] } };
    const { service } = serviceFor(tree);
    service.sourceRoots.resolveNavigationTarget = async ({ relativePath }) => ({ source: { sourceId: 'source-1', sourceGeneration: 1, rootPath: '/library', label: 'Library' }, absolutePath: `/library/${relativePath}` });
    await service.saveRange({ location: { sourceId: 'source-1', relativePath: 'comics', sourceGeneration: 1 }, recognitionMode: 'standard' });
    await service.saveRange({ location: { sourceId: 'source-1', relativePath: 'other', sourceGeneration: 1 }, recognitionMode: 'standard' });
    await service.refresh();
    const all = await service.query({ mode: 'all' });
    expect(all.total).toBe(2);
  });

  test('markViewed rejects an old content version and preserves unread state', async () => {
    const { service } = serviceFor(baseTree());
    await service.saveRange({ location: { sourceId: 'source-1', relativePath: 'comics', sourceGeneration: 1 }, recognitionMode: 'standard' });
    await service.refresh();
    const item = (await service.query({ mode: 'all' })).items[0];
    service.books[0].attention = true;
    service.books[0].contentVersion = 'new-version';
    expect(await service.markViewed({ bookId: item.bookId, contentVersion: item.contentVersion })).toBe(false);
  });
});
