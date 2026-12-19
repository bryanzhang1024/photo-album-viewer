/** @jest-environment node */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { SINGLETON_WORKS_ID } = require('../../src/common/cosWorks');
const {
  CosCatalogService,
  MIXED_LOOK_ID,
  UNSPECIFIED_LOOK_ID,
  UNKNOWN_COSER_ID,
  SINGLETON_COSERS_ID
} = require('../../src/main/services/CosCatalogService');

function writeSet(rootPath, folderName, metadata, imageNames = ['01.jpg']) {
  const setPath = path.join(rootPath, folderName);
  fs.mkdirSync(setPath, { recursive: true });
  fs.writeFileSync(path.join(setPath, 'cosset.json'), JSON.stringify(metadata));
  imageNames.forEach((name) => {
    fs.writeFileSync(path.join(setPath, name), 'image');
  });
  return setPath;
}

function metadata(overrides = {}) {
  return {
    schema: 'cosset/1',
    id: 'set-default',
    display_name: '默认套图',
    cosers: [],
    characters: [],
    looks: [],
    works: [],
    themes: [],
    type: '角色Cos',
    ...overrides
  };
}

describe('CosCatalogService', () => {
  let fixturePath;
  let rootA;
  let rootB;
  let service;
  let summary;

  beforeEach(async () => {
    fixturePath = fs.mkdtempSync(path.join(os.tmpdir(), 'cos-catalog-'));
    rootA = path.join(fixturePath, 'root-a');
    rootB = path.join(fixturePath, 'root-b');
    fs.mkdirSync(rootA);
    fs.mkdirSync(rootB);

    writeSet(rootA, 'single', metadata({
      id: 'set-single',
      display_name: '初音未来 兔子洞',
      cosers: ['Alice'],
      characters: ['初音未来'],
      looks: ['兔子洞'],
      works: ['VOCALOID']
    }), ['10.jpg', '2.jpg', 'notes.txt']);

    writeSet(rootA, 'multi-coser', metadata({
      id: 'set-multi-coser',
      display_name: '双人 韶华',
      cosers: ['Alice', 'Bob'],
      characters: ['初音未来'],
      looks: ['韶华']
    }));

    writeSet(rootA, 'ambiguous', metadata({
      id: 'set-ambiguous',
      display_name: '双角色双造型',
      cosers: ['Bob'],
      characters: ['初音未来', '镜音铃'],
      looks: ['兔子洞', '泳装']
    }));

    writeSet(rootA, 'no-look', metadata({
      id: 'set-no-look',
      display_name: '未标造型',
      characters: ['镜音铃']
    }));

    const brokenPath = path.join(rootA, 'broken');
    fs.mkdirSync(brokenPath);
    fs.writeFileSync(path.join(brokenPath, 'cosset.json'), '{broken-json');

    writeSet(rootB, 'single-copy', metadata({
      id: 'set-single',
      display_name: '初音未来 兔子洞',
      cosers: ['Alice'],
      characters: ['初音未来'],
      looks: ['兔子洞'],
      works: ['VOCALOID']
    }), ['2.jpg']);

    service = new CosCatalogService();
    summary = await service.buildIndex([
      { id: 'root-a', path: rootA, label: 'A' },
      { id: 'root-b', path: rootB, label: 'B' }
    ]);
  });

  afterEach(() => {
    fs.rmSync(fixturePath, { recursive: true, force: true });
  });

  test('角色先按置顶、再按自然名称及 ID 排序，筛选与分页不影响置顶计数', () => {
    service.characterSets.clear();
    for (const name of ['Hero 10', 'hero 2', 'Hero 2', 'Hero 1']) {
      service.characterSets.set(name, new Set(['set-single']));
    }
    service.characterAliases.set('Hero 10', new Set(['Toki']));
    service.setCharacterPinData({ pinnedIds: ['character:Hero 10', 'character:Hero 2', 'character:hero 2', 'character:隐藏'] });

    const pages = [0, 1, 2, 3].map(offset => service.listCharacters({ limit: 1, offset }));
    expect(pages.every(page => page.pinnedCount === 3 && page.total === 4)).toBe(true);
    expect(pages.flatMap(page => page.items).map(({ id, pinned }) => [id, pinned])).toEqual([
      ['character:Hero 2', true], ['character:hero 2', true], ['character:Hero 10', true], ['character:Hero 1', false]
    ]);
    expect(service.listCharacters({ pinnedOnly: true })).toMatchObject({ total: 3, pinnedCount: 3 });
    expect(service.listCharacters({ pinnedOnly: true, query: 'ＴＯＫＩ Hero' })).toMatchObject({
      items: [{ id: 'character:Hero 10', pinned: true }], total: 1, pinnedCount: 3
    });
    expect(service.listCharacters({ pinnedOnly: true, query: 'Hero 1', offset: 1 })).toMatchObject({
      items: [], pinnedCount: 3
    });
  });

  test('角色按套数分组排序，平手按自然名称升序，分页无重无漏', () => {
    const setIds = ['set-single', 'set-multi-coser', 'set-ambiguous', 'set-no-look'];
    const counts = [
      ['Hero 20', 2], ['Hero 10', 1], ['Hero 2', 1],
      ['Hero 30', 3], ['Hero 40', 4], ['Hero 5', 3]
    ];
    service.characterSets = new Map(counts.map(([name, count]) => [name, new Set(setIds.slice(0, count))]));
    service.setCharacterPinData({ pinnedIds: ['character:Hero 20', 'character:Hero 10', 'character:Hero 2'] });

    const desc = ['Hero 20', 'Hero 2', 'Hero 10', 'Hero 40', 'Hero 5', 'Hero 30'];
    const asc = ['Hero 2', 'Hero 10', 'Hero 20', 'Hero 5', 'Hero 30', 'Hero 40'];
    const options = { sortBy: 'setCount' };
    expect(service.listCharacters(options).items.map(item => item.name)).toEqual(desc);
    expect(service.listCharacters({ ...options, sortDirection: 'invalid' }).items.map(item => item.name)).toEqual(desc);
    for (const [sortDirection, expected] of [['desc', desc], ['asc', asc]]) {
      const pages = [0, 2, 4, 6].map(offset => service.listCharacters({ ...options, sortDirection, offset, limit: 2 }));
      expect(pages.every(page => page.total === 6 && page.pinnedCount === 3)).toBe(true);
      expect(pages.flatMap(page => page.items.map(({ name, pinned }) => [name, pinned])))
        .toEqual(expected.map((name, index) => [name, index < 3]));
    }
    expect(service.listCharacters({ sortBy: 'name', sortDirection: 'desc' }).items.map(({ name, pinned }) => [name, pinned]))
      .toEqual([['Hero 20', true], ['Hero 10', true], ['Hero 2', true], ['Hero 40', false], ['Hero 30', false], ['Hero 5', false]]);
  });

  test('sorts the complete filtered set list before pagination and uses that order for navigation', () => {
    const options = { coserId: 'coser:Alice', sortBy: 'imageCount', sortDirection: 'desc' };
    expect(service.listSets({ ...options, limit: 1 }).items.map(item => item.id)).toEqual(['set-single']);
    expect(service.listSets({ ...options, offset: 1, limit: 1 }).items.map(item => item.id)).toEqual(['set-multi-coser']);
    expect(service.listSetIds(options)).toEqual(['set-single', 'set-multi-coser']);
    expect(service.listSetIds({ ...options, sortDirection: 'asc' })).toEqual(['set-multi-coser', 'set-single']);
  });

  test('orders sets by folder modification time and preserves it through a cache round trip', async () => {
    fs.utimesSync(path.join(rootA, 'single'), new Date(100000), new Date(100000));
    fs.utimesSync(path.join(rootA, 'multi-coser'), new Date(200000), new Date(200000));
    await service.buildIndex([{ id: 'root-a', path: rootA, label: 'A' }]);
    expect(service.getSet('set-single').lastModified).toBe(100000);
    const options = { coserId: 'coser:Alice', sortBy: 'lastModified', sortDirection: 'desc' };
    expect(service.listSets(options).items.map(item => item.id)).toEqual(['set-multi-coser', 'set-single']);
    const restored = new CosCatalogService();
    restored.importSnapshot(service.exportSnapshot(), [{ id: 'root-a', path: rootA, status: 'online' }]);
    expect(restored.listSetIds(options)).toEqual(['set-multi-coser', 'set-single']);
  });

  test('keeps the earliest valid metadata intake across copies and accepts old snapshots', async () => {
    const root = { id: 'root-a', path: rootA, status: 'offline' };
    writeSet(rootA, 'intake-copy-a', metadata({ id: 'intake-copy', added_at: '2024-05-09' }));
    writeSet(rootA, 'intake-copy-b', metadata({ id: 'intake-copy', added_at: '2024-05-03T15:42:00Z' }));
    writeSet(rootA, 'intake-copy-c', metadata({ id: 'intake-copy', added_at: '2024-05-01T15:42:00' }));
    writeSet(rootA, 'invalid-intake', metadata({ id: 'invalid-intake', added_at: '2024-02-30' }));
    writeSet(rootA, 'nonpositive-intake', metadata({ id: 'nonpositive-intake', added_at: '1970-01-01T00:00:00Z' }));
    await service.buildIndex([root]);

    const snapshot = service.exportSnapshot();
    const timestamp = Date.parse('2024-05-03T15:42:00Z');
    expect(service.sets.get('intake-copy').metadataAddedAt).toBe(timestamp);
    expect(service.sets.get('invalid-intake').metadataAddedAt).toBeNull();
    expect(service.sets.get('nonpositive-intake').metadataAddedAt).toBeNull();
    expect(service.getErrors()).toHaveLength(1); // Only the pre-existing malformed JSON.
    expect(snapshot.sets.find(set => set.id === 'intake-copy').metadataAddedAt).toBe(timestamp);

    const restored = new CosCatalogService();
    restored.importSnapshot(snapshot, [root], { rootId: root.id });
    expect(restored.sets.get('intake-copy').metadataAddedAt).toBe(timestamp);
    const oldSets = snapshot.sets.map(({ metadataAddedAt, mediaDate, ...set }) => set);
    restored.importSnapshot({ ...snapshot, sets: oldSets }, [root], { rootId: root.id });
    expect(restored.sets.get('intake-copy')).toMatchObject({ metadataAddedAt: null, mediaDate: 0 });
    expect(restored.getSet('intake-copy').mediaDate).toBeNull();
  });

  test('uses the first naturally ordered image time and sorts unknown dates last in either direction', async () => {
    const rootPath = path.join(fixturePath, 'media-dates');
    const root = { id: 'dates', path: rootPath, status: 'online' };
    const older = new Date('2010-01-01T00:00:00Z');
    const newer = new Date('2015-06-10T00:00:00Z');
    const future = new Date(Date.now() + 2 * 86400000);
    const create = (id, title, times) => {
      const setPath = writeSet(root.path, id, metadata({ id, display_name: title }), Object.keys(times));
      for (const [filename, date] of Object.entries(times)) {
        fs.utimesSync(path.join(setPath, filename), date, date);
      }
    };

    create('older', 'Z', { '10.jpg': newer, '2.jpg': older });
    create('a-id', 'Title 10', { '01.jpg': newer });
    create('b-id', 'Title 2', { '01.jpg': newer });
    create('next-early', 'Title 2', { '01.jpg': newer });
    create('too-early', 'A', { '01.jpg': new Date('2009-12-31T23:59:59Z') });
    create('future', 'B', { '01.jpg': future });
    create('empty', 'C', {});
    await service.buildIndex([root]);

    expect(service.getSet('older')).toMatchObject({ mediaDate: +older, firstIntakeAt: null });
    expect(service.getSet('future').mediaDate).toBeNull();
    expect(service.getSet('too-early').mediaDate).toBeNull();
    expect(service.getSet('empty').mediaDate).toBeNull();
    const list = (catalog, sortDirection) => catalog.listSets({ sortBy: 'mediaDate', sortDirection }).items.map(set => set.id);
    const newerIds = ['b-id', 'next-early', 'a-id'];
    const unknownIds = ['too-early', 'future', 'empty'];
    expect(list(service, 'asc')).toEqual(['older', ...newerIds, ...unknownIds]);
    expect(list(service, 'desc')).toEqual([...newerIds, 'older', ...unknownIds]);

    const restored = new CosCatalogService();
    restored.importSnapshot(service.exportSnapshot(), [{ ...root, status: 'offline' }], { rootId: root.id });
    expect(restored.getSet('older').mediaDate).toBe(+older);
    expect(list(restored, 'desc')).toEqual(list(service, 'desc'));
    expect(restored.listSets({ sortBy: 'firstIntakeAt' }).items).toEqual([]);
  });

  test.each([false, true])('keeps a set when representative stat is unavailable (throws: %s)', async throws => {
    const rootPath = path.join(fixturePath, 'stat-unavailable');
    writeSet(rootPath, 'sample', metadata({ id: 'sample' }), ['01.jpg', '02.jpg']);
    const stat = throws ? async candidate => {
      if (candidate.endsWith('.jpg')) throw new Error('file disappeared during scan');
      return fs.promises.stat(candidate);
    } : undefined;
    const catalog = new CosCatalogService({ fs: { ...fs.promises, stat } });
    await catalog.buildIndex([{ id: 'stat-unavailable', path: rootPath }]);
    expect(catalog.getSet('sample')).toMatchObject({ mediaDate: null, imageCount: 2 });
    expect(catalog.getErrors()).toEqual([]);
  });

  test('keeps recent sets in the same natural title order as intake sorting when dates tie', () => {
    service.sets.get('set-single').displayName = 'Title 2';
    service.sets.get('set-multi-coser').displayName = 'Title 10';
    service.firstIntakeDates = new Map([
      ['set-single', Date.UTC(2024, 0, 1)],
      ['set-multi-coser', Date.UTC(2024, 0, 1)]
    ]);
    const options = { sortDirection: 'desc' };
    const ids = sortBy => service.listSets({ ...options, sortBy }).items.map(set => set.id);
    expect(ids('firstIntakeAt')).toEqual(['set-single', 'set-multi-coser']);
    expect(ids('firstIntakeAt')).toEqual(ids('intakeAt').slice(0, 2));
  });

  test('return anchors include unavailable cards in their displayed positions', () => {
    service.sets.get('set-single').status = 'offline';
    const options = { sortBy: 'imageCount', sortDirection: 'desc' };
    expect(service.listSetIds({ ...options, includeUnavailable: true })).toEqual(
      service.listSets(options).items.map(item => item.id));
    expect(service.listSetIds(options)).not.toContain('set-single');
  });

  test('random candidates cover the complete filtered index and exclude offline or empty sets', () => {
    const ids = service.listRandomSetIds({ viewKind: 'sets', characterId: 'character:初音未来', lookId: 'look:兔子洞' });
    expect(ids).toEqual(['set-single']);
    expect(service.listRandomSetIds({ viewKind: 'sets', query: '韶华' })).toEqual(['set-multi-coser']);
    expect(service.listRandomSetIds({ viewKind: 'sets', type: '不存在' })).toEqual([]);
    service.sets.get('set-single').status = 'offline';
    service.sets.get('set-multi-coser').imageCount = 0;
    const remaining = service.listRandomSetIds({ viewKind: 'landing' });
    expect(remaining).not.toContain('set-single');
    expect(remaining).not.toContain('set-multi-coser');
  });

  test.each(['G44 飞鸟马时', '飞鸟马时 G44', '  ｇ４４　飞鸟马时  '])('unifies lists, location and navigation for %s', async query => {
    writeSet(rootA, 'g44', metadata({
      id: 'g44', display_name: '摄影作品', cosers: ['G44'], characters: ['飞鸟马时'],
      character_aliases: { 飞鸟马时: ['Toki'] }
    }));
    writeSet(rootA, 'unrelated', metadata({ id: 'unrelated', cosers: ['G44'] }));
    await service.buildIndex([{ id: 'root-a', path: rootA }]);
    const options = { viewKind: 'characters', query, anchorId: 'g44', sortBy: 'imageCount' };
    expect(service.listSets(options)).toMatchObject({ items: [{ id: 'g44' }], total: 1, anchorIndex: 0 });
    expect(service.listSetIds(options)).toEqual(['g44']);
    expect(service.listRandomSetIds(options)).toEqual(['g44']);
    expect(service.listSets({ ...options, characterId: 'character:镜音铃' }).total).toBe(0);
    expect(service.listSets({ query: 'G-44 飞鸟马时' }).total).toBe(0);
    const restored = new CosCatalogService();
    restored.importSnapshot(service.exportSnapshot(), [{ id: 'root-a', path: rootA, status: 'online' }]);
    expect(restored.listCharacters({ query: 'ＴＯＫＩ 飞鸟马时' }).items).toMatchObject([{ name: '飞鸟马时' }]);
    expect(restored.listCosers({ query: 'G44 飞鸟马时' }).total).toBe(0);
  });

  test('random candidates are not limited to the first display page', () => {
    const template = service.sets.get('set-single');
    for (let i = 0; i < 210; i += 1) service.sets.set(`extra-${i}`, { ...template, id: `extra-${i}` });
    const ids = service.listRandomSetIds({ viewKind: 'landing' });
    expect(ids).toHaveLength(214);
    expect(new Set(ids).size).toBe(214);
    expect(ids).toContain('extra-209');
  });

  test('builds one logical record per stable set id and reports bad metadata', () => {
    expect(summary).toMatchObject({
      setCount: 4,
      characterCount: 2,
      coserCount: 2,
      coserCategoryCount: 3,
      errorCount: 1
    });

    const record = service.getSet('set-single');
    expect(record).toMatchObject({
      id: 'set-single',
      displayName: '初音未来 兔子洞',
      imageCount: 2
    });
    expect(record.locations).toHaveLength(2);
    expect(record.coverMediaId).toEqual(expect.any(String));
    expect(record).not.toHaveProperty('absolutePath');
    expect(service.getErrors()[0]).toMatchObject({ rootId: 'root-a' });
  });

  test('adds multi-valued sets to every character and coser without duplicating sets', () => {
    const characters = service.listCharacters().items;
    expect(characters.map(({ name, setCount }) => [name, setCount])).toEqual([
      ['初音未来', 3],
      ['镜音铃', 2]
    ]);

    const cosers = service.listCosers().items;
    expect(cosers.map(({ id, name, setCount }) => [id, name, setCount])).toEqual([
      [UNKNOWN_COSER_ID, '未署名', 1],
      ['coser:Alice', 'Alice', 2],
      ['coser:Bob', 'Bob', 2]
    ]);

    expect(service.listSets({ coserId: 'coser:Bob' }).items.map((item) => item.id).sort()).toEqual([
      'set-ambiguous',
      'set-multi-coser'
    ]);
  });

  test('groups one-set cosers into one deduplicated Other entry by default request', async () => {
    writeSet(rootA, 'solo-carol', metadata({
      id: 'set-solo-carol',
      display_name: 'Carol 单人套图',
      cosers: ['Carol']
    }));
    writeSet(rootA, 'solo-shared', metadata({
      id: 'set-solo-shared',
      display_name: 'Dana Eve 双人套图',
      cosers: ['Dana', 'Eve']
    }));
    await service.buildIndex([
      { id: 'root-a', path: rootA, label: 'A' },
      { id: 'root-b', path: rootB, label: 'B' }
    ]);

    expect(service.listCosers({ groupSingletons: true }).items.map((item) => ({
      id: item.id,
      setCount: item.setCount,
      coserCount: item.coserCount
    }))).toEqual([
      { id: SINGLETON_COSERS_ID, setCount: 2, coserCount: 3 },
      { id: UNKNOWN_COSER_ID, setCount: 1, coserCount: undefined },
      { id: 'coser:Alice', setCount: 2, coserCount: undefined },
      { id: 'coser:Bob', setCount: 2, coserCount: undefined }
    ]);
    expect(service.listSets({ coserId: SINGLETON_COSERS_ID }).items.map((item) => item.id)).toEqual([
      'set-solo-carol',
      'set-solo-shared'
    ]);
  });

  test('searches one-set cosers by their real names instead of hiding them in Other', async () => {
    writeSet(rootA, 'solo-carol', metadata({
      id: 'set-solo-carol',
      display_name: 'Carol 单人套图',
      cosers: ['Carol']
    }));
    await service.buildIndex([
      { id: 'root-a', path: rootA, label: 'A' },
      { id: 'root-b', path: rootB, label: 'B' }
    ]);

    expect(service.listCosers({ groupSingletons: true, query: 'carol' }).items).toEqual([
      expect.objectContaining({ id: 'coser:Carol', name: 'Carol', setCount: 1 })
    ]);
  });

  test('uses mixed look for ambiguous character-look pairing instead of a cross product', () => {
    const hatsuneLooks = service.listLooks({ characterId: 'character:初音未来' }).items;
    expect(hatsuneLooks.map(({ id, name, setCount }) => [id, name, setCount])).toEqual([
      [MIXED_LOOK_ID, '混合造型', 1],
      ['look:兔子洞', '兔子洞', 1],
      ['look:韶华', '韶华', 1]
    ]);

    expect(service.listSets({
      characterId: 'character:初音未来',
      lookId: 'look:兔子洞'
    }).items.map((item) => item.id)).toEqual(['set-single']);

    expect(service.listSets({
      characterId: 'character:初音未来',
      lookId: MIXED_LOOK_ID
    }).items.map((item) => item.id)).toEqual(['set-ambiguous']);

    expect(service.listSets({
      characterId: 'character:初音未来'
    }).total).toBe(3);
  });

  test('puts a missing look into the unclassified bucket', () => {
    const rinLooks = service.listLooks({ characterId: 'character:镜音铃' }).items;
    expect(rinLooks.map(({ id, name, setCount }) => [id, name, setCount])).toEqual([
      [MIXED_LOOK_ID, '混合造型', 1],
      [UNSPECIFIED_LOOK_ID, '未细分', 1]
    ]);
  });

  test('searches metadata, paginates set cards, and naturally orders media', () => {
    expect(service.listSets({ query: 'vocaloid' }).items.map((item) => item.id)).toEqual([
      'set-single'
    ]);

    const page = service.listSets({ offset: 1, limit: 2 });
    expect(page).toMatchObject({ total: 4, offset: 1, limit: 2 });
    expect(page.items).toHaveLength(2);

    const media = service.listSetMedia('set-single');
    expect(media.items.map((item) => item.name)).toEqual(['2.jpg', '10.jpg']);
    expect(media.items[0]).not.toHaveProperty('absolutePath');
    expect(service.resolveMediaPath(media.items[0].id)).toBe(path.join(rootA, 'single', '2.jpg'));
  });

  test('round-trips a path-free cache snapshot and marks media offline by root status', () => {
    const snapshot = service.exportSnapshot();
    expect(JSON.stringify(snapshot)).not.toContain(rootA);
    expect(JSON.stringify(snapshot)).not.toContain(rootB);
    expect(snapshot.version).toBe(3);
    expect(snapshot.sets.find((item) => item.id === 'set-single').media).toMatchObject({
      rootId: 'root-a',
      paths: ['single/2.jpg', 'single/10.jpg']
    });

    const restored = new CosCatalogService();
    restored.importSnapshot(snapshot, [
      { id: 'root-a', path: rootA, status: 'offline' },
      { id: 'root-b', path: rootB, status: 'online' }
    ]);

    expect(restored.listSets({ characterId: 'character:初音未来' }).total).toBe(3);
    expect(restored.getSet('set-single')).toMatchObject({ status: 'online', imageCount: 1 });
    expect(restored.getSet('set-multi-coser')).toMatchObject({ status: 'offline' });
    expect(restored.resolveMediaPath(restored.getSet('set-single').coverMediaId)).toBe(path.join(rootB, 'single-copy', '2.jpg'));
  });

  test('lists exact works and known styles with counts, search aliases and stable pagination', async () => {
    writeSet(rootA, 'work-10', metadata({
      id: 'work-10', works: ['Series 10', 'Series 2'], style_tags: ['bunny', 'maid', 'unknown', 'bunny']
    }));
    writeSet(rootA, 'work-2', metadata({
      id: 'work-2', works: ['Series 2'], style_tags: ['bunny', 'jk_uniform']
    }));
    writeSet(rootA, 'work-1', metadata({ id: 'work-1', works: ['Series 1'] }));
    await service.buildIndex([{ id: 'root-a', path: rootA }]);

    expect(service.listWorks({ query: ' SERIES ', limit: 1 })).toMatchObject({
      total: 3, items: [{ id: 'work:Series 2', name: 'Series 2', setCount: 2 }]
    });
    expect(service.listWorks({ query: 'series', offset: 1 }).items.map(item => item.name))
      .toEqual(['Series 1', 'Series 10']);
    expect(service.listWorks({ query: 'series', sortDirection: 'asc' }).items.map(item => item.name))
      .toEqual(['Series 1', 'Series 10', 'Series 2']);
    expect(service.listWorks({ query: 'series', sortBy: 'name', sortDirection: 'desc' }).items.map(item => item.name))
      .toEqual(['Series 10', 'Series 2', 'Series 1']);
    expect(service.listWorks().total).toBe(4);
    expect(service.listStyles({ limit: 1 })).toMatchObject({
      total: 3, items: [{ id: 'style:bunny', name: '兔女郎', setCount: 2 }]
    });
    expect(service.listStyles({ query: ' JK 水手服' }).items).toMatchObject([
      { id: 'style:jk_uniform', name: 'JK／校服', setCount: 1 }
    ]);
    expect(service.listStyles({ sortBy: 'setCount', sortDirection: 'asc', offset: 2 }).items)
      .toMatchObject([{ id: 'style:bunny' }]);
    expect(service.listStyles({ query: '兔耳', pinnedOnly: true }).total).toBe(1);
    expect(service.listSetIds({ query: '兔女郎' })).toEqual(['work-2', 'work-10']);
    expect(service.listSetIds({ workId: 'work:Series 10', styleId: 'style:bunny' })).toEqual(['work-10']);
    service.removeSetLocation('work-10', service.getSet('work-10').locationId);
    expect(service.workSets.has('Series 10')).toBe(false);
    expect(service.styleSets.has('maid')).toBe(false);
    expect(service.styleSets.get('bunny')).toEqual(new Set(['work-2']));
  });

  test('groups singleton works only in the unsearched overview and lists the same works inside the group', async () => {
    writeSet(rootA, 'work-1', metadata({
      id: 'work-1', works: ['Long Series', 'Rare A', 'Rare B', '其他'], style_tags: ['bunny'], is_selfie: true
    }));
    writeSet(rootA, 'work-2', metadata({ id: 'work-2', works: ['Long Series', 'Rare C', '未归类', '  '] }));
    await service.buildIndex([{ id: 'root-a', path: rootA }]);

    const overview = { groupSingletons: true };
    const directIds = ['work:Long Series', 'work:其他', 'work:未归类'];
    for (const sortBy of ['name', 'setCount']) {
      for (const sortDirection of ['asc', 'desc']) {
        const page = service.listWorks({ ...overview, sortBy, sortDirection, limit: 3 });
        expect(page.total).toBe(4);
        expect(page.items.map(item => item.id).sort()).toEqual(directIds);
        expect(service.listWorks({ ...overview, sortBy, sortDirection, offset: 3 }).items).toEqual([
          expect.objectContaining({ id: SINGLETON_WORKS_ID, name: '其他原作', workCount: 4, setCount: 3 })
        ]);
      }
    }
    expect(service.listWorks({ ...overview, query: '  ' }).items.at(-1).id).toBe(SINGLETON_WORKS_ID);
    expect(service.listWorks({ ...overview, query: ' rare ' }).items.map(item => item.id))
      .toEqual(['work:Rare A', 'work:Rare B', 'work:Rare C']);
    expect(service.listWorks({ singletonWorksOnly: true }).items.map(item => item.id))
      .toEqual(['work:Rare A', 'work:Rare B', 'work:Rare C', 'work:VOCALOID']);
    expect(service.listWorks({ singletonWorksOnly: true, query: 'rare b' }).items)
      .toMatchObject([{ id: 'work:Rare B', setCount: 1 }]);
    expect(service.listSetIds({ workId: 'work:Rare B' })).toEqual(['work-1']);
    expect(service.listSetIds({ workId: 'work:Rare B', hideSelfies: true })).toEqual([]);
    expect(service.listStyles().items).toMatchObject([{ id: 'style:bunny', setCount: 1 }]);
    expect(service.listCosers({ groupSingletons: true }).items.map(item => item.id))
      .toEqual([UNKNOWN_COSER_ID, 'coser:Alice', 'coser:Bob']);
  });

  test('keeps work, style and strict selfie filters in separate LRU entries, with no fallback for invalid IDs', async () => {
    writeSet(rootA, 'selfie', metadata({ id: 'selfie', display_name: 'A', works: ['X'],
      style_tags: ['bunny'], is_selfie: true }));
    writeSet(rootA, 'ordinary', metadata({ id: 'ordinary', display_name: 'B', works: ['X', 'Y'],
      style_tags: ['bunny', 'maid'], is_selfie: 'true' }));
    await service.buildIndex([{ id: 'root-a', path: rootA }]);
    expect(service.listSetIds({ workId: 'work:X' })).toEqual(['selfie', 'ordinary']);
    expect(service.listSetIds({ workId: 'work:Y' })).toEqual(['ordinary']);
    expect(service.listSets({ styleId: 'style:bunny', limit: 1 }).items[0].id).toBe('selfie');
    expect(service.listSets({ styleId: 'style:bunny', limit: 1, hideSelfies: true }).items[0].id).toBe('ordinary');
    expect(service.listSetIds({ styleId: 'style:bunny', hideSelfies: 'true' })).toEqual(['selfie', 'ordinary']);
    expect(service.listSetIds({ styleId: 'style:maid' })).toEqual(['ordinary']);
    expect(service.setListCache.size).toBe(5);
    const unfiltered = service.listSetIds();
    for (const field of ['workId', 'styleId']) {
      for (const invalid of ['', null, false, 'other:bunny', `${field.slice(0, -2)}:unknown`]) {
        expect(service.listSetIds({ [field]: invalid })).toEqual([]);
      }
    }
    expect(service.listSetIds()).toEqual(unfiltered);
  });

  test.each([1, 2, 3])('v%i offline snapshots accept missing fields and discard malformed classification data', version => {
    const root = { id: 'root-a', path: rootA, status: 'offline' };
    const record = service.sets.get('set-single');
    const cached = service.exportSet(record, [record.locations[0]]);
    const { styleTags, isSelfie, classificationVersion, ...legacy } = cached;
    const restored = new CosCatalogService();
    const read = set => restored.importSnapshot({ version, sets: [set] }, [root], { rootId: root.id });
    read(legacy);
    expect(restored.getSet(record.id)).toMatchObject({
      status: 'offline', styleTags: [], isSelfie: false, classificationVersion: null
    });
    read({ ...legacy, styleTags: [null, 9, 'unknown'], isSelfie: 'true', classificationVersion: {} });
    expect(restored.getSet(record.id)).toMatchObject({
      status: 'offline', styleTags: [], isSelfie: false, classificationVersion: null
    });
    expect(() => read({ ...legacy, media: { rootId: root.id, paths: ['wrong-folder/01.jpg'] } }))
      .toThrow('Invalid Cos cached media');
  });

  test('keeps the first classified copy, preserves each copy in cache and recomputes after removal', async () => {
    writeSet(rootA, '00', metadata({ id: 'copies', works: ['A work'] }));
    writeSet(rootA, '01', metadata({ id: 'copies', works: ['A work'],
      style_tags: ['bunny'], is_selfie: true, classification_version: 'style-rules/1' }));
    writeSet(rootA, '02', metadata({ id: 'copies', works: ['A work'], style_tags: ['maid'] }));
    writeSet(rootA, '03', metadata({ id: 'copies', works: ['A work'] }));
    const root = { id: 'root-a', path: rootA, status: 'offline' };
    await service.buildIndex([root]);
    expect(service.getSet('copies')).toMatchObject({
      styleTags: ['bunny'], isSelfie: true, classificationVersion: 'style-rules/1'
    });
    const [first, classified, secondClassified, last] = service.sets.get('copies').locations;
    expect(service.exportSet(service.sets.get('copies'), [first]).styleTags).toEqual([]);
    const restored = new CosCatalogService();
    restored.importSnapshot(service.exportSnapshot(), [root], { rootId: root.id });
    restored.removeSetLocation('copies', classified.locationId);
    expect(restored.getSet('copies')).toMatchObject({ styleTags: ['maid'], isSelfie: false, classificationVersion: null });
    expect(restored.styleSets.has('bunny')).toBe(false);
    expect(restored.styleSets.get('maid')).toEqual(new Set(['copies']));
    restored.removeSetLocation('copies', secondClassified.locationId);
    expect(restored.styleSets.has('maid')).toBe(false);
    restored.removeSetLocation('copies', first.locationId);
    expect(restored.workSets.get('A work')).toEqual(new Set(['copies']));
    restored.removeSetLocation('copies', last.locationId);
    expect(restored.workSets.has('A work')).toBe(false);
    expect(restored.getSet('copies')).toBeNull();
  });
});

describe('人物置顶与署名映射', () => {
  test('套数和自然名称都相同时按 ID 决定顺序，默认名称排序保留原有顺序', () => {
    const service = new CosCatalogService();
    service.coserSets = new Map([
      ['alice', new Set(['set-lowercase'])],
      ['Alice', new Set(['set-uppercase'])]
    ]);
    const ids = options => service.listCosers(options).items.map(item => item.id);
    expect(ids()).toEqual(['coser:alice', 'coser:Alice']);
    expect(ids({ sortBy: 'setCount' })).toEqual(['coser:Alice', 'coser:alice']);
  });

  test.each([true, false])('署名按套数在分页前排序，特殊分组固定在尾部（人物资料：%s）', withPersonData => {
    const service = new CosCatalogService();
    const counts = [
      ['A 10', 2], ['A 2', 2], ['Z', 3], ['B', 4], ['C', 2], ['D', 2],
      ['单套一', 1], ['单套二', 1], ['单套三', 1], ['单套四', 1], ['单套五', 1], [null, 6]
    ];
    for (const [name, count] of counts) {
      for (let index = 0; index < count; index++) {
        const id = `${name}:${index}`;
        service.ingestRecord({
          id, displayName: id, originalName: id, cosers: name ? [name] : [],
          characters: [], looks: [], works: [], themes: [], kinds: ['sets'], type: '',
          media: [], imageCount: 1, status: 'online', locations: []
        });
      }
    }
    if (withPersonData) service.setPersonData({ likedIds: ['coser:A 10', 'coser:A 2', 'coser:Z'] });

    const options = { groupSingletons: true };
    const specials = ['其他', '未署名'];
    const names = result => result.items.map(item => item.name);
    expect(names(service.listCosers(options))).toEqual(withPersonData
      ? ['A 2', 'A 10', 'Z', ...specials, 'B', 'C', 'D']
      : [...specials, 'A 2', 'A 10', 'B', 'C', 'D', 'Z']);
    expect(names(service.listCosers({ ...options, sortBy: 'name', sortDirection: 'desc' }))).toEqual(withPersonData
      ? ['Z', 'A 10', 'A 2', ...specials, 'D', 'C', 'B']
      : [...specials, 'Z', 'D', 'C', 'B', 'A 10', 'A 2']);

    const desc = withPersonData ? ['Z', 'A 2', 'A 10', 'B', 'C', 'D'] : ['B', 'Z', 'A 2', 'A 10', 'C', 'D'];
    const asc = withPersonData ? ['A 2', 'A 10', 'Z', 'C', 'D', 'B'] : ['A 2', 'A 10', 'C', 'D', 'Z', 'B'];
    const byCount = { ...options, sortBy: 'setCount' };
    const defaultResult = service.listCosers(byCount);
    expect(names(defaultResult)).toEqual([...desc, ...specials]);
    expect(defaultResult.items.slice(-2).map(item => item.setCount)).toEqual([5, 6]);
    if (withPersonData) {
      expect(service.listPeople({ ...byCount, likedOnly: true })).toMatchObject({ total: 3, likedCount: 3 });
    }
    for (const [sortDirection, expected] of [['asc', asc], ['desc', desc]]) {
      const pages = [0, 2, 4, 6].map(offset => service.listCosers({ ...byCount, sortDirection, offset, limit: 2 }));
      expect(pages.every(page => page.total === 8)).toBe(true);
      expect(pages.flatMap(names)).toEqual([...expected, ...specials]);
    }
  });

  function catalog() {
    const service = new CosCatalogService();
    for (const [id, name, cosers] of [['s2', '第二套', ['樱落酱w', '合作人']], ['s10', '第十套', ['樱落酱']], ['u', '未知', ['樱落酱']], ['other', '待探索', ['陌生人']]]) {
      service.ingestRecord({ id, displayName: name, originalName: name, cosers, characters: [], looks: [], works: [], themes: [], kinds: ['sets'], type: '', media: [], imageCount: 1, status: 'online', locations: [] });
    }
    return service;
  }
  const identity = { schema: 'cos-identity-mapping/1', people: [{ person_id: 'person:sakura', canonical_name: '樱落酱', liked: true }], automatic_matches: [{ set_id: 's2', original_alias: '樱落酱w', person_id: 'person:sakura', canonical_name: '樱落酱', status: 'confirmed' }] };
  function activate(service, liked = ['person:sakura']) { service.setPersonData({ identity, likedIds: liked, revision: 'r1' }); }
  test('confirmed per-set alias unifies the entry and preserves co-credit', () => {
    const service = catalog(); activate(service);
    const result = service.listCosers({ groupSingletons: false });
    expect(result.items.find(x => x.id === 'person:sakura')).toMatchObject({ name: '樱落酱', setCount: 3, liked: true });
    expect(result.items.some(x => x.name === '樱落酱w')).toBe(false);
    expect(result.items.find(x => x.name === '合作人').setCount).toBe(1);
  });
  test('liked singleton is outside other and sorted before pagination', () => {
    const service = catalog(); activate(service, ['coser:陌生人']);
    expect(service.listCosers({ groupSingletons: true, limit: 1 }).items[0]).toMatchObject({ name: '陌生人', liked: true });
    expect(service.listCosers({ groupSingletons: true, likedOnly: true }).items).toHaveLength(1);
    expect(service.listSets({ coserId: SINGLETON_COSERS_ID }).items.map(x => x.id)).not.toContain('other');
  });
  test('inherits confirmed aliases across a person’s works without lifting the pin filter', () => {
    const service = catalog();
    const query = '第十套 樱落酱Ｗ';
    expect(service.listSets({ query }).total).toBe(0);
    activate(service);
    const options = { query, coserId: 'person:sakura' };
    expect(service.listSetIds(options)).toEqual(['s10']);
    expect(service.listRandomSetIds(options)).toEqual(['s10']);
    expect(service.listSets(options).total).toBe(1);
    expect(service.listCosers({ groupSingletons: true, query: '陌生人' }).total).toBe(1);
    expect(service.listCosers({ groupSingletons: true, query: '陌生人', likedOnly: true }).total).toBe(0);
    service.setPersonData(null);
    expect(service.listSets({ query }).total).toBe(0);
    expect(service.listCosers({ query: '陌生人', likedOnly: true }).total).toBe(0);
  });

  test('a confirmed alias remains searchable without its source set in the current index', () => {
    const service = catalog();
    service.setPersonData({
      identity: {
        ...identity,
        automatic_matches: identity.automatic_matches.map(match => ({ ...match, set_id: 'retired-source-set' }))
      },
      likedIds: []
    });
    expect(service.listSetIds({ query: '第十套 樱落酱Ｗ' })).toEqual(['s10']);
    expect(service.listSetIds({ coserId: 'person:sakura' })).not.toContain('s2');
  });

  test('an unconfirmed alias does not merge a set into a canonical person', () => {
    const service = catalog();
    service.setPersonData({
      identity: {
        ...identity,
        automatic_matches: identity.automatic_matches.map(x => ({ ...x, status: 'unresolved' }))
      },
      likedIds: []
    });
    expect(service.listCosers().items.some(x => x.name === '樱落酱w')).toBe(true);
    expect(service.listSetIds({ coserId: 'person:sakura' })).not.toContain('s2');
  });
});

test('最近添加分页和换套共用最新 200 套确认入库记录，普通入库排序保留未知日期', () => {
  const service = new CosCatalogService();
  const dated = Array.from({ length: 205 }, (_, i) => ({
    id: `set-${i}`, displayName: i === 0 ? '早期独有作品' : `Set ${i}`, status: 'online', imageCount: 1,
    isSelfie: i === 204
  }));
  service.sets = new Map([...dated, {
    id: 'undated', displayName: 'Undated', searchText: 'undated', status: 'online', imageCount: 1
  }].map(record => [record.id, record]));
  service.firstIntakeDates = new Map(dated.map(({ id }, i) => [id, i + 1]));
  // Exercise the real result selection and pagination, independent of DTO metadata.
  service.toSetDto = record => record;
  const recent = { viewKind: 'recent' };
  expect(service.listSets({ ...recent, limit: 2, offset: 198 })).toMatchObject({
    total: 200, items: [{ id: 'set-6' }, { id: 'set-5' }]
  });
  expect(service.listSets({ ...recent, query: '早期独有作品' }).total).toBe(0);
  expect(service.listSetIds({ ...recent, query: 'set 204' })).toEqual(['set-204']);
  expect(service.listSetIds({ ...recent, query: 'set 204', hideSelfies: true })).toEqual([]);
  expect(service.listSetIds({ ...recent, hideSelfies: true })).toHaveLength(199);
  expect(service.listSetIds({ ...recent, hideSelfies: true }).at(-1)).toBe('set-5');
  expect(service.listRandomSetIds({ ...recent, query: 'set 204' })).toEqual(['set-204']);
  expect(service.listSetIds({ sortBy: 'intakeAt', sortDirection: 'desc' }).at(-1)).toBe('undated');
});
