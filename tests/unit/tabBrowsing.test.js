import { loadBrowsing, saveBrowsing } from '../../src/ui/data/tabBrowsing';
const location = { kind: 'folder', sourceId: 'a', relativePath: '' };
const page = JSON.stringify(['old', location]);
const key = JSON.stringify([page, 'query']);
const grid = { anchor: 'image:a', top: 45, index: 1, offset: 5, count: 120 };

test('存档仅含数据，重建标签身份，保留排序来源与分范围位置', () => {
  const value = { tabId: 'old', grid, cosSort: { field: 'imageCount', direction: 'desc' }, cosSource: 's', likedOnly: true, variants: { scope: { grid, onChange: () => {} } }, onChange: () => {}, lastReturnToken: 'temporary' };
  const saved = saveBrowsing('old', { [page]: 'query' }, new Map([[key, value]]));
  expect(JSON.stringify(saved)).not.toContain('temporary');
  const queries = {}, memories = new Map();
  loadBrowsing(JSON.parse(JSON.stringify(saved)), 'new', queries, memories);
  const nextPage = JSON.stringify(['new', location]);
  expect(queries[nextPage]).toBe('query');
  expect(memories.get(JSON.stringify([nextPage, 'query']))).toEqual({ tabId: 'new', grid, cosSort: value.cosSort, cosSource: 's', likedOnly: true, variants: { scope: { grid } } });
  expect(saveBrowsing('other', { [page]: 'query' }, new Map([[key, value]]))).toEqual({ version: 1, queries: [], memories: [] });
});

test.each([undefined, { version: 2 }, { version: 1, queries: [null, {}, [location, 42]], memories: [null, [location, 5, {}]] }])('旧或损坏扩展不影响导航，跳过无效数据 %j', saved => {
  const queries = {}, memories = new Map();
  expect(() => loadBrowsing(saved, 'new', queries, memories)).not.toThrow();
  expect(queries).toEqual({}); expect(memories.size).toBe(0);
});

test.each([NaN, Infinity, -1])('非法数值 %s 丢弃快照，仍保留有效偏好', top => {
  const queries = {}, memories = new Map();
  loadBrowsing({ version: 1, memories: [[location, '', { grid: { ...grid, top }, cosSource: 's' }]] }, 'new', queries, memories);
  expect([...memories.values()][0]).toEqual({ tabId: 'new', cosSource: 's' });
});

test('顶部留白对应的负行内偏移合法，不能丢弃顶部快照', () => {
  const memories = new Map();
  loadBrowsing({ version: 1, memories: [[location, '', { grid: { ...grid, top: 0, index: 0, offset: -16 } }]] }, 'new', {}, memories);
  expect([...memories.values()][0].grid.offset).toBe(-16);
});
