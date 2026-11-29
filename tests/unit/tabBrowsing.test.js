import { createSessionSerializer, loadBrowsing } from '../../src/ui/data/tabBrowsing';
const location = { kind: 'folder', sourceId: 'a', relativePath: '' };
const page = JSON.stringify(['old', location]);
const key = JSON.stringify([page, 'query']);
const grid = { anchor: 'image:a', top: 45, index: 1, offset: 5, count: 120 };

test('存档仅含数据，重建标签身份，保留排序来源与分范围位置', () => {
  const value = { tabId: 'old', grid, cosSort: { field: 'imageCount', direction: 'desc' }, cosSource: 's', likedOnly: true, variants: { scope: { grid, onChange: () => {} } }, onChange: () => {}, lastReturnToken: 'temporary' };
  const tabs = ['old', 'other'].map(id => ({ id, history: [location], historyIndex: 0 }));
  const serialize = createSessionSerializer();
  const saved = JSON.parse(serialize(tabs, 0, { [page]: 'query' }, new Map([[key, value]]), new Set()));
  const browsing = saved.tabs[0].browsing;
  const clean = { grid, cosSort: value.cosSort, cosSource: 's', likedOnly: true, variants: { scope: { grid } } };
  expect(browsing).toEqual({ version: 1, queries: [[location, 'query']], memories: [[location, 'query', clean]] });
  expect(saved.tabs[1].browsing).toEqual({ version: 1, queries: [], memories: [] });
  const queries = {}, memories = new Map();
  loadBrowsing(browsing, 'new', queries, memories);
  const nextPage = JSON.stringify(['new', location]);
  expect(queries[nextPage]).toBe('query');
  expect(memories.get(JSON.stringify([nextPage, 'query']))).toEqual({ tabId: 'new', ...clean });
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

test('会话保存一次分配所有标签的记录，结果保持旧存档格式', () => {
  const tabs = ['old', 'other'].map(id => ({ id, history: [location], historyIndex: 0 }));
  const queries = { [page]: 'query', [JSON.stringify(['other', location])]: '' };
  const memories = new Map([[key, { tabId: 'old', grid }], [JSON.stringify([JSON.stringify(['other', location]), '']), { tabId: 'other', grid }]]);
  const iterator = jest.spyOn(memories, Symbol.iterator);
  const serialize = createSessionSerializer();
  const saved = JSON.parse(serialize(tabs, 1, queries, memories, new Set()));
  expect(iterator).toHaveBeenCalledTimes(1);
  expect(saved).toEqual({
    tabs: ['query', ''].map(query => ({
      history: [location],
      historyIndex: 0,
      browsing: { version: 1, queries: [[location, query]], memories: [[location, query, { grid }]] }
    })),
    activeIndex: 1
  });
});

test('只切换当前标签时复用存档，滚动变动只重建对应标签，关闭后不残留', () => {
  const tabs = ['old', 'other'].map(id => ({ id, history: [location], historyIndex: 0 }));
  const otherKey = JSON.stringify([JSON.stringify(['other', location]), '']);
  let reads = 0;
  const other = { tabId: 'other', get grid() { reads++; return grid; } };
  const memories = new Map([[key, { tabId: 'old', grid }], [otherKey, other]]);
  const serialize = createSessionSerializer();
  serialize(tabs, 0, {}, memories, new Set());
  reads = 0;
  const iterator = jest.spyOn(memories, Symbol.iterator);
  expect(JSON.parse(serialize(tabs, 1, {}, memories, new Set())).activeIndex).toBe(1);
  expect(iterator).not.toHaveBeenCalled();
  memories.get(key).grid = { ...grid, top: 123 };
  const saved = JSON.parse(serialize(tabs, 0, {}, memories, new Set(['old'])));
  expect(saved.tabs[0].browsing.memories[0][2].grid.top).toBe(123);
  expect(reads).toBe(0);
  const closed = JSON.parse(serialize(tabs.slice(1), 0, {}, memories, new Set()));
  expect(closed.tabs).toHaveLength(1);
  expect(closed.tabs[0].browsing.memories[0][2].grid.top).toBe(45);
});

test('历史、搜索和变体更新能保存；损坏键和已关闭标签记录不影响其它存档', () => {
  const serialize = createSessionSerializer();
  const tabs = [{ id: 'old', history: [location], historyIndex: 0 }];
  const memories = new Map([[key, { grid }], ['bad-key', {}], [JSON.stringify(['bad-page', '']), {}]]);
  serialize(tabs, 0, {}, memories, new Set());
  const next = [{ ...tabs[0], history: [location, { kind: 'roots' }], historyIndex: 1 }];
  memories.get(key).variants = { filtered: { likedOnly: true, grid } };
  const queries = { [page]: 'changed', broken: 'ignored', [JSON.stringify(['closed', location])]: 'ignored' };
  const saved = JSON.parse(serialize(next, 0, queries, memories, new Set(['old'])));
  expect(saved.tabs[0].history).toHaveLength(2);
  expect(saved.tabs[0].historyIndex).toBe(1);
  expect(saved.tabs[0].browsing.queries).toEqual([[location, 'changed']]);
  expect(saved.tabs[0].browsing.memories[0][2].variants.filtered.likedOnly).toBe(true);
});
