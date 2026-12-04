/** @jest-environment node */

const fs = require('fs');
const os = require('os');
const path = require('path');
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

  test('classification searches randomize sets belonging to matching entities', () => {
    expect(service.listRandomSetIds({ viewKind: 'characters', query: '镜音铃' })).toEqual(['set-ambiguous', 'set-no-look']);
    expect(service.listRandomSetIds({ viewKind: 'cosers', query: 'Alice' }).sort()).toEqual(['set-multi-coser', 'set-single']);
    expect(service.listRandomSetIds({ viewKind: 'looks', characterId: 'character:初音未来', query: '兔子洞' })).toEqual(['set-single']);
    expect(service.listRandomSetIds({ viewKind: 'sets', coserId: SINGLETON_COSERS_ID })).toEqual([]);
  });

  test.each([
    { viewKind: 'characters', query: '镜音铃' },
    { viewKind: 'cosers', query: 'Alice' },
    { viewKind: 'looks', characterId: 'character:初音未来', query: '兔子洞' }
  ])('ordered navigation keeps the searched $viewKind membership rather than matching set titles', options => {
    // This unrelated set mentions every query in its title, but belongs to none
    // of the searched entities (the ambiguous fixture also has a mixed look).
    service.sets.get('set-no-look').searchText += ' alice 兔子洞';
    service.sets.get('set-multi-coser').searchText += ' 镜音铃';
    const eligible = new Set(service.listRandomSetIds(options));
    const expected = service.orderedSets({ ...options, query: '', sortBy: 'imageCount', sortDirection: 'desc' })
      .filter(item => eligible.has(item.id)).map(item => item.id);
    expect(service.listSetIds({ ...options, sortBy: 'imageCount', sortDirection: 'desc' })).toEqual(expected);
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
});

describe('人物喜欢与独立来源顺序', () => {
  function catalog() {
    const service = new CosCatalogService();
    for (const [id, name, cosers] of [['s2', '第二套', ['樱落酱w', '合作人']], ['s10', '第十套', ['樱落酱']], ['u', '未知', ['樱落酱']], ['other', '待探索', ['陌生人']]]) {
      service.ingestRecord({ id, displayName: name, originalName: name, cosers, characters: [], looks: [], works: [], themes: [], kinds: ['sets'], type: '', media: [], imageCount: 1, status: 'online', locations: [] });
    }
    return service;
  }
  const identity = { schema: 'cos-identity-mapping/1', people: [{ person_id: 'person:sakura', canonical_name: '樱落酱', liked: true }], automatic_matches: [{ set_id: 's2', original_alias: '樱落酱w', person_id: 'person:sakura', canonical_name: '樱落酱', status: 'confirmed' }] };
  const order = { schema: 'cos-person-source-order/1', sources: [{ sequence_id: 'web', kind: 'uploader_directory', publisher: '来源A' }, { sequence_id: 'old', kind: 'documented_local_collection' }], sets: [{ id: 's2', person_ids: ['person:sakura', 'person:co'], positions: [{ sequence_id: 'web', position_number: 2, status: 'verified' }, { sequence_id: 'old', position_number: 200, status: 'verified' }] }, { id: 's10', positions: [{ sequence_id: 'web', position_number: 10, status: 'verified' }] }] };
  function activate(service, liked = ['person:sakura']) { service.setPersonData({ identity, order, likedIds: liked, revision: 'r1' }); }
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
  test('same-source numeric order is shared by pagination and adjacent navigation; unknown stays last both ways', () => {
    const service = catalog(); activate(service);
    const options = { coserId: 'person:sakura', sortBy: 'sourceOrder', sortDirection: 'desc', sequenceId: 'web' };
    expect(service.listSets({ ...options, limit: 1 }).items.map(x => x.id)).toEqual(['s10']);
    expect(service.listSetIds(options)).toEqual(['s10', 's2', 'u']);
    expect(service.listSetIds({ ...options, sortDirection: 'asc' })).toEqual(['s2', 's10', 'u']);
    expect(service.listSetIds({ ...options, query: '第二' })).toEqual(['s2']);
    expect(service.listSets(options).orderInfo).toMatchObject({ sequenceId: 'web', knownCount: 2, unknownCount: 1, globalUnknownCount: 1 });
  });
  test('unconfirmed alias and isolated observed numbers do not activate; invalid explicit source cannot silently switch', () => {
    const service = catalog(); service.setPersonData({ identity: { ...identity, automatic_matches: identity.automatic_matches.map(x => ({ ...x, status: 'unresolved' })) }, order, likedIds: [] });
    expect(service.listCosers().items.some(x => x.name === '樱落酱w')).toBe(true);
    expect(service.listSets({ coserId: 'person:sakura', sortBy: 'sourceOrder', sequenceId: 'missing' }).orderInfo.knownCount).toBe(0);
  });
  test('same numbered different IDs remain tied and stable; other sources are never compared', () => {
    const service = catalog(); activate(service);
    const options = { coserId: 'person:sakura', sortBy: 'sourceOrder', sequenceId: 'old', sortDirection: 'desc' };
    expect(service.listSetIds(options)[0]).toBe('s2');
    expect(service.listSets(options).items.slice(1).every(x => x.sourceOrder === null)).toBe(true);
    expect(new Set(service.listSetIds(options)).size).toBe(3);
  });
});
