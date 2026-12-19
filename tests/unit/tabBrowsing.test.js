import { cosListVariant, createSessionSerializer, decodeTabSnapshot, loadBrowsing, pageIdentity } from '../../src/ui/data/tabBrowsing';
const location = { kind: 'folder', sourceId: 'a', relativePath: '' };
const page = JSON.stringify(['old', location]);
const key = JSON.stringify([page, 'query']);
const grid = { anchor: 'image:a', top: 45, index: 1, offset: 5, count: 120 };

test('类型变体兼容旧的全部键，具名署名类型随标签和稳定 ID 恢复', () => {
  const sort = { sortBy: 'intakeAt', sortDirection: 'desc' };
  const all = cosListVariant(sort);
  expect(all).toBe('[{"field":"intakeAt","direction":"desc"},""]');
  expect(cosListVariant({ ...sort, type: '' })).toBe(all);
  expect(cosListVariant({ ...sort, hideSelfies: false })).toBe(all);
  expect(cosListVariant({ ...sort, hideSelfies: 'true' })).toBe(all);
  expect(cosListVariant({ ...sort, hideSelfies: true })).not.toBe(all);
  const typed = cosListVariant({ ...sort, type: '原创写真' });
  expect(typed).not.toBe(all);
  expect(typed).not.toBe(cosListVariant({ ...sort, type: '写真合集' }));
  const list = { kind: 'cos-sets', viewKind: 'cosers', entity: { id: 'person:a', name: '旧名' } };
  const renamed = { ...list, entity: { ...list.entity, name: '新名' } };
  const special = { ...list, entity: { id: 'coser:__unknown__' } };
  const other = { ...list, entity: { id: 'person:b' } };
  const cosers = { kind: 'cos-cosers' };
  const pageKey = (tab, location) => JSON.stringify([tab, pageIdentity(location)]);
  const memoryKey = tab => JSON.stringify([pageKey(tab, list), '']);
  const memories = new Map([[memoryKey('a'), { variants: { [all]: { grid }, [typed]: { grid: { ...grid, top: 87 } } } }]]);
  const preferences = new Map([
    [pageKey('a', list), { type: '原创写真' }],
    [pageKey('b', renamed), { type: '写真合集' }],
    [pageKey('a', special), { type: '角色Cos' }],
    [pageKey('a', other), { type: '无效值' }],
    [pageKey('a', cosers), { cosSort: { field: 'setCount', direction: 'asc' } }]
  ]);
  const tabs = [
    { id: 'a', history: [cosers, list, special, other, renamed], historyIndex: 4 },
    { id: 'b', history: [renamed], historyIndex: 0 }
  ];
  const raw = createSessionSerializer()(tabs, 0, {}, memories, new Set(), preferences);
  const ids = ['a-new', 'b-new'];
  const restored = decodeTabSnapshot(raw, () => ids.shift());
  expect(restored.preferences).toEqual(new Map([
    [pageKey('a-new', renamed), { type: '原创写真' }],
    [pageKey('b-new', list), { type: '写真合集' }],
    [pageKey('a-new', cosers), { cosSort: { field: 'setCount', direction: 'asc' } }]
  ]));
  expect(restored.scrollMemories.get(memoryKey('a-new')).variants).toEqual(memories.get(memoryKey('a')).variants);
});

test('跨标签与历史的相同收藏队列只写一次，并兼容内联队列', () => {
  const queue = ['first', 'second'].map(id => ({ collection: 'albums', id, name: id }));
  const history = queue.map(({ id }, index) => ({
    kind: 'cos-set', setId: id, origin: { viewKind: 'favorites', queue: [...queue], index }
  }));
  const tabs = ['old', 'other'].map(id => ({ id, history, historyIndex: 1 }));
  const serialize = createSessionSerializer();
  const raw = serialize(tabs, 1, {}, new Map(), new Set());
  expect(raw.match(/"collection":"albums"/g)).toHaveLength(2);
  const restored = decodeTabSnapshot(raw, () => 'new');
  expect(restored.tabs.map(tab => tab.history)).toEqual([history, history]);
  expect(restored.tabs[0].history[0].origin.queue).toBe(restored.tabs[1].history[1].origin.queue);
  expect(decodeTabSnapshot(JSON.stringify(tabs), () => 'legacy').tabs[0].history).toEqual(history);
  expect(serialize(tabs.slice(1), 0, {}, new Map(), new Set())).toContain('"queueId"');
  expect(serialize([{ id: 'other', history: [location], historyIndex: 0 }], 0, {}, new Map(), new Set()))
    .not.toContain('"favoriteQueues"');
});

test('旧署名会话用当前搜索词的筛选迁移到页面偏好，保留各搜索词的滚动记录', () => {
  const person = { kind: 'cos-cosers' };
  const scoped = { 'people:true': { grid } };
  const restored = decodeTabSnapshot(JSON.stringify({ tabs: [{
    history: [person], browsing: {
      version: 1,
      queries: [[person, 'A']],
      memories: [[person, 'A', { likedOnly: true, variants: scoped }], [person, '', { likedOnly: false }]]
    }
  }] }), () => 'new');
  const pageKey = JSON.stringify(['new', person]);
  expect(restored.preferences.get(pageKey)).toEqual({ likedOnly: true });
  expect(restored.scrollMemories.get(JSON.stringify([pageKey, 'A']))).toEqual({ tabId: 'new', variants: scoped });
});

test('存档仅含数据，重建标签身份，保留排序与分范围位置，不再保存编号来源', () => {
  const value = { tabId: 'old', grid, cosSort: { field: 'imageCount', direction: 'desc' }, cosSource: 's', likedOnly: true, variants: { scope: { grid, onChange: () => {} } }, onChange: () => {}, lastReturnToken: 'temporary' };
  const tabs = ['old', 'other'].map(id => ({ id, history: [location], historyIndex: 0 }));
  const serialize = createSessionSerializer();
  const saved = JSON.parse(serialize(tabs, 0, { [page]: 'query' }, new Map([[key, value]]), new Set()));
  const browsing = saved.tabs[0].browsing;
  const clean = { grid, cosSort: value.cosSort, likedOnly: true, variants: { scope: { grid } } };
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
  const cosSort = { field: 'imageCount', direction: 'desc' };
  loadBrowsing({ version: 1, memories: [[location, '', { grid: { ...grid, top }, cosSort }]] }, 'new', queries, memories);
  expect([...memories.values()][0]).toEqual({ tabId: 'new', cosSort });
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

test('Cos 套图搜索和滚动按 setId 识别，不按入口和队列识别', () => {
  const queries = {}, memories = new Map();
  const recent = { kind: 'cos-set', setId: 's1', origin: { viewKind: 'recent' } };
  const favorite = { kind: 'cos-set', setId: 's1', origin: { viewKind: 'favorites' } };
  loadBrowsing({ version: 1, queries: [[recent, 'portrait']], memories: [[recent, 'portrait', { grid }]] }, 'new', queries, memories);
  const pageKey = JSON.stringify(['new', pageIdentity(favorite)]);
  expect(queries[pageKey]).toBe('portrait');
  expect(memories.get(JSON.stringify([pageKey, 'portrait'])).grid).toEqual(grid);
});

test('手动标签组解码兼容旧的历史数组，丢掉过期兄弟提示但保留历史索引', () => {
  const raw = JSON.stringify([{ history: [location, { ...location, relativePath: 'a', siblings: ['a', 'b'] }], historyIndex: 1 }]);
  const restored = decodeTabSnapshot(raw, () => 'new');
  expect(restored.tabs).toEqual([{ id: 'new', history: [location, { ...location, relativePath: 'a' }], historyIndex: 1 }]);
  expect(restored.activeTabId).toBe('new');
});

test('超出上限的搜索位置保留最近结果，不写入无锚点的空分桶', () => {
  const serialize = createSessionSerializer();
  const tabs = [{ id: 'old', history: [location], historyIndex: 0 }];
  const memories = new Map(Array.from({ length: 130 }, (_, i) => [
    JSON.stringify([page, String(i)]), i === 129 ? { variants: { unused: {} } } : { grid }
  ]));
  const [{ browsing }] = JSON.parse(serialize(tabs, 0, {}, memories, new Set())).tabs;
  expect(browsing.memories).toHaveLength(96);
  expect(browsing.memories[0][1]).toBe('33');
  expect(browsing.memories.at(-1)[1]).toBe('128');
});

test.each(['intakeAt', 'mediaDate'])('标签会话保存并恢复显式选择的 %s 升序', field => {
  const person = { kind: 'cos-sets', viewKind: 'cosers', entity: { id: 'person:a', name: 'A' } };
  const identity = pageIdentity(person);
  const album = { kind: 'cos-set', setId: 'set-a', options: {
    coserId: 'person:a', sortBy: field, sortDirection: 'asc'
  } };
  const tabs = [{ id: 'old', history: [person, album], historyIndex: 1 }];
  const cosSort = { field, direction: 'asc' };
  const preferences = new Map([[JSON.stringify(['old', identity]), { cosSort }]]);
  const raw = createSessionSerializer()(tabs, 0, {}, new Map(), new Set(), preferences);
  expect(JSON.parse(raw).tabs[0].browsing.preferences).toEqual([[identity, { cosSort }]]);
  const restored = decodeTabSnapshot(raw, () => 'new');
  expect(restored.preferences.get(JSON.stringify(['new', identity]))).toEqual({ cosSort });
  expect(restored.tabs[0].history[1]).toEqual(album);
});

test('按套数排序只在分类总览保存和恢复', () => {
  const overviews = ['cos-characters', 'cos-cosers', 'cos-works', 'cos-styles'].map(kind => ({ kind }));
  const history = [...overviews, { kind: 'cos-sets', viewKind: 'all' },
    { kind: 'cos-sets', viewKind: 'characters', entity: { id: 'character:a', name: 'A' } },
    { kind: 'cos-set', setId: 'set-a' }, location];
  const tabs = [{ id: 'old', history, historyIndex: 0 }];
  const value = { cosSort: { field: 'setCount', direction: 'desc' } };
  const preferences = new Map(history.map(page => [JSON.stringify(['old', pageIdentity(page)]), value]));
  const raw = createSessionSerializer()(tabs, 0, {}, new Map(), new Set(), preferences);
  const snapshot = JSON.parse(raw);
  expect(snapshot.tabs[0].browsing.preferences).toEqual(overviews.map(page => [page, value]));

  // 即使外部存档混入了其它页面的套数排序，恢复时也会丢弃。
  snapshot.tabs[0].browsing.preferences = history.map(page => [pageIdentity(page), value]);
  const restored = decodeTabSnapshot(JSON.stringify(snapshot), () => 'new');
  for (const page of overviews) {
    expect(restored.preferences.get(JSON.stringify(['new', page]))).toEqual(value);
  }
  for (const page of history.slice(overviews.length)) {
    expect(restored.preferences.get(JSON.stringify(['new', pageIdentity(page)]))).not.toHaveProperty('cosSort');
  }
});

test('旧首页迁移不覆盖全部作品，且保留历史光标和最近添加来源', () => {
  const home = { kind: 'cos-home' };
  const all = { kind: 'cos-sets', viewKind: 'all' };
  const oldAlbum = { kind: 'cos-set', setId: 's1', origin: { viewKind: 'recent' } };
  const unrelated = { kind: 'cos-characters' };
  const newerAlbum = { kind: 'cos-set', setId: 'new', origin: { list: all, visit: { index: 2 } } };
  const entry = {
    history: [unrelated, home, all, oldAlbum, newerAlbum, unrelated],
    historyIndex: 1,
    browsing: {
      version: 1, queries: [[all, '现有搜索'], [home, '旧搜索']],
      preferences: [[all, { cosSort: { field: 'mediaDate', direction: 'asc' } }],
        [home, { cosSort: { field: 'name', direction: 'asc' } }]],
      memories: [[all, '现有搜索', { grid }], [home, '现有搜索', { grid: { ...grid, top: 0 } }]]
    }
  };
  for (const raw of [{ tabs: [entry] }, [entry]]) {
    const { tabs, pageQueries, preferences, scrollMemories } = decodeTabSnapshot(JSON.stringify(raw), () => 'tab');
    const [{ history, historyIndex }] = tabs;
    expect(history[historyIndex]).toEqual(all);
    expect(history[0]).toEqual(unrelated);
    expect(history.at(-1)).toEqual(unrelated);
    expect(history.find(location => location.kind === 'cos-set')).toMatchObject({
      origin: { viewKind: 'all', list: { ...all, recentOnly: true } },
      options: { viewKind: 'recent', sortBy: 'firstIntakeAt', sortDirection: 'desc' }
    });
    expect(Object.values(pageQueries)).toEqual(['现有搜索']);
    expect([...preferences.values()]).toEqual([{ cosSort: { field: 'mediaDate', direction: 'asc' } }]);
    expect([...scrollMemories.values()]).toMatchObject([{ grid }]);
    expect(history.find(location => location.setId === 'new').origin.visit.index).toBe(historyIndex);
  }
});

test('角色筛选只保存到自己的标签和页面，旧的全部角色滚动锚点仍可恢复', () => {
  const characters = { kind: 'cos-characters' };
  const cosers = { kind: 'cos-cosers' };
  const tabs = [
    { id: 'old', history: [characters, cosers, location], historyIndex: 0 },
    { id: 'fresh', history: [characters], historyIndex: 0 }
  ];
  const keyFor = (id, identity) => JSON.stringify([id, identity]);
  const prefs = new Map([
    [keyFor('old', characters), { characterPinnedOnly: true, likedOnly: true }],
    [keyFor('old', cosers), { likedOnly: false, characterPinnedOnly: true }],
    [keyFor('old', location), { characterPinnedOnly: true }]
  ]);
  const variants = { 'people:false': { grid }, 'characters:pinned': { grid: { ...grid, top: 90 } } };
  const characterMemory = id => JSON.stringify([keyFor(id, characters), 'Miku']);
  const serialized = createSessionSerializer()(tabs, 0, { [keyFor('old', characters)]: 'Miku' },
    new Map([[characterMemory('old'), { variants }]]), new Set(), prefs);
  const ids = ['restored', 'fresh'];
  const restored = decodeTabSnapshot(serialized, () => ids.shift());
  expect(restored.preferences).toEqual(new Map([
    [keyFor('restored', characters), { characterPinnedOnly: true }],
    [keyFor('restored', cosers), { likedOnly: false }]
  ]));
  expect(restored.scrollMemories.get(characterMemory('restored')).variants).toEqual(variants);
  expect(restored.tabs[0].history).toEqual(tabs[0].history);
  expect(pageIdentity({ ...characters, characterPinnedOnly: true })).toEqual(characters);
});
