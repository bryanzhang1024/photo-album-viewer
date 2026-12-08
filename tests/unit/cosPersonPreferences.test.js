/** @jest-environment node */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CosPersonPreferencesService } = require('../../src/main/services/CosPersonPreferencesService');
let dir, configPath, metadataDir;
const identity = { schema: 'cos-identity-mapping/1', people: [{ person_id: 'person:a', canonical_name: 'A', liked: true }], automatic_matches: [] };
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pav-people-')); configPath = path.join(dir, 'preferences.json'); metadataDir = dir; fs.writeFileSync(path.join(dir, '人物身份.json'), JSON.stringify(identity)); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
test('imports approved likes once; explicit false survives metadata refresh and restart', async () => {
  const service = new CosPersonPreferencesService({ configPath, metadataDir }); await service.initialize(); expect(service.getData().likedIds).toEqual(['person:a']);
  await service.setLiked('person:a', false); await service.reloadMetadata(); expect(service.getData().likedIds).toEqual([]);
  const next = new CosPersonPreferencesService({ configPath, metadataDir }); await next.initialize(); expect(next.getData().likedIds).toEqual([]); expect(JSON.parse(fs.readFileSync(configPath)).people['person:a'].liked).toBe(false);
});
test('serializes concurrent likes without losing either change', async () => {
  const service = new CosPersonPreferencesService({ configPath, metadataDir }); await service.initialize(); await Promise.all([service.setLiked('coser:B', true), service.setLiked('coser:C', true)]); expect(service.getData().likedIds).toEqual(expect.arrayContaining(['coser:B', 'coser:C']));
});
test('a late first import serializes with pending explicit likes and keeps their decisions', async () => {
  const identityFile = path.join(metadataDir, '人物身份.json');
  fs.unlinkSync(identityFile);
  let releaseWrite;
  const holdWrite = new Promise(resolve => { releaseWrite = resolve; });
  let writing;
  const startedWrite = new Promise(resolve => { writing = resolve; });
  let published;
  const validatedPublication = new Promise(resolve => { published = resolve; });
  const api = {
    ...fs.promises,
    async rename(from, to) {
      const next = JSON.parse(await fs.promises.readFile(from, 'utf8'));
      if (!next.imported && next.people['person:a']?.liked === false) {
        writing();
        await holdWrite;
      }
      await fs.promises.rename(from, to);
    }
  };
  const service = new CosPersonPreferencesService({ configPath, metadataDir, fs: api });
  await service.initialize();
  await service.setLiked('person:b', true);
  const dislike = service.setLiked('person:a', false);
  await startedWrite;
  fs.writeFileSync(identityFile, JSON.stringify({
    ...identity,
    people: [
      ...identity.people,
      { person_id: 'person:b', canonical_name: 'B', liked: false },
      { person_id: 'person:c', canonical_name: 'C', liked: true }
    ]
  }));
  const validate = service.validate.bind(service);
  jest.spyOn(service, 'validate').mockImplementation((...args) => {
    validate(...args);
    published();
  });
  const importing = service.reloadMetadata();
  await validatedPublication;
  releaseWrite();
  await Promise.all([dislike, importing]);

  expect(service.getData()).toMatchObject({ likedIds: ['person:b', 'person:c'], error: null });
  expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toMatchObject({
    imported: true,
    people: { 'person:a': { liked: false }, 'person:b': { liked: true }, 'person:c': { liked: true } }
  });
});

test('atomic preference writes use distinct temporary filenames', async () => {
  const temporaryNames = [];
  const service = new CosPersonPreferencesService({
    configPath,
    metadataDir,
    fs: {
      ...fs.promises,
      writeFile(file, ...args) {
        temporaryNames.push(file);
        return fs.promises.writeFile(file, ...args);
      }
    }
  });
  await service.initialize();
  await service.setLiked('person:a', false);
  expect(new Set(temporaryNames).size).toBe(2);
  expect(temporaryNames.every(file => file.startsWith(`${configPath}.`) && file.endsWith('.tmp'))).toBe(true);
});

test('a metadata refresh before initialize reads existing explicit preferences before importing', async () => {
  fs.writeFileSync(configPath, JSON.stringify({
    version: 1, imported: false, people: { 'person:a': { liked: false }, 'person:b': { liked: true } }
  }));
  const service = new CosPersonPreferencesService({ configPath, metadataDir });

  await service.reloadMetadata();

  expect(service.getData().likedIds).toEqual(['person:b']);
  expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toMatchObject({
    imported: true, people: { 'person:a': { liked: false }, 'person:b': { liked: true } }
  });
});
test('failed write leaves prior in-memory and persisted likes unchanged', async () => {
  const api = Object.create(fs.promises); const service = new CosPersonPreferencesService({ configPath, metadataDir, fs: api }); await service.initialize(); api.rename = async () => { throw new Error('磁盘只读'); };
  await expect(service.setLiked('person:a', false)).rejects.toThrow('磁盘只读'); expect(service.getData().likedIds).toEqual(['person:a']); expect(JSON.parse(fs.readFileSync(configPath)).people['person:a'].liked).toBe(true);
});
test('corrupt personal data is preserved and does not reseed or overwrite on toggle', async () => {
  fs.writeFileSync(configPath, '{broken'); const service = new CosPersonPreferencesService({ configPath, metadataDir }); await service.initialize(); expect(service.getData().error).toBeTruthy(); await expect(service.setLiked('person:a', true)).rejects.toThrow(); expect(fs.readFileSync(configPath, 'utf8')).toBe('{broken');
});
test('missing identity is normal, even after a prior successful load', async () => {
  const service = new CosPersonPreferencesService({ configPath, metadataDir });
  await service.initialize();
  fs.unlinkSync(path.join(dir, '人物身份.json'));

  await service.reloadMetadata();

  expect(service.getData()).toMatchObject({ metadataError: null, likedIds: ['person:a'] });
  expect(service.getData().identity).toBeUndefined();
});

test('invalid obsolete order and receipt files are never read', async () => {
  fs.writeFileSync(path.join(dir, '套图顺序.json'), '{broken');
  fs.writeFileSync(path.join(dir, '发布回执.json'), '{broken');
  const readFile = jest.fn((...args) => fs.promises.readFile(...args));
  const service = new CosPersonPreferencesService({
    configPath, metadataDir, requireReceipt: true, fs: { ...fs.promises, readFile }
  });

  await service.initialize();

  expect(service.getData()).toMatchObject({ metadataError: null, likedIds: ['person:a'] });
  expect(readFile.mock.calls.map(([file]) => file)).toEqual(expect.arrayContaining([
    configPath, path.join(dir, '人物身份.json')
  ]));
  expect(readFile.mock.calls.map(([file]) => file)).not.toEqual(expect.arrayContaining([
    path.join(dir, '套图顺序.json')
  ]));
  expect(readFile.mock.calls.map(([file]) => file)).not.toEqual(expect.arrayContaining([
    path.join(dir, '发布回执.json')
  ]));
});

test.each([
  ['null person', { people: [null] }],
  ['array person', { people: [[]] }],
  ['blank person id', { people: [{ person_id: 'person: ', canonical_name: 'A' }] }],
  ['non-string name', { people: [{ person_id: 'person:a', canonical_name: {} }] }],
  ['contradictory person id', { people: [...identity.people, { person_id: 'person:a', canonical_name: 'Different' }] }],
  ['null match', { automatic_matches: [null] }],
  ['empty match', { automatic_matches: [{}] }],
  ['invalid match target', { automatic_matches: [
    { set_id: 'set-one', original_alias: 'Alias', person_id: 'person:a', canonical_name: 42, status: 'confirmed' }
  ] }]
])('rejects %s before publishing person data', async (_kind, invalid) => {
  fs.writeFileSync(path.join(dir, '人物身份.json'), JSON.stringify({ ...identity, ...invalid }));
  const service = new CosPersonPreferencesService({ configPath, metadataDir });

  await expect(service.initialize()).resolves.toBeUndefined();

  expect(service.getData().metadataError).toBeTruthy();
  expect(service.getData().identity).toBeUndefined();
  expect(fs.existsSync(configPath)).toBe(false);
});

test('accepts a complete confirmed match for a person without a pinned-person ID', async () => {
  const automaticMatch = {
    set_id: 'set-one', original_alias: 'Alias', person_id: null, canonical_name: 'B', status: 'confirmed'
  };
  fs.writeFileSync(path.join(dir, '人物身份.json'), JSON.stringify({
    ...identity, automatic_matches: [automaticMatch]
  }));
  const service = new CosPersonPreferencesService({ configPath, metadataDir });

  await service.initialize();

  expect(service.getData()).toMatchObject({
    identity: { automatic_matches: [automaticMatch] }, metadataError: null
  });
});

test('retries a corrupt personal file and restores pins in the running service after repair', async () => {
  fs.writeFileSync(configPath, '{broken');
  const service = new CosPersonPreferencesService({ configPath, metadataDir });
  await service.initialize();
  expect(service.getData()).toMatchObject({ personalError: expect.any(String), metadataError: null });
  await expect(service.setLiked('person:a', true)).rejects.toThrow();
  expect(fs.readFileSync(configPath, 'utf8')).toBe('{broken');

  fs.writeFileSync(configPath, JSON.stringify({
    version: 1, imported: true, people: { 'person:restored': { liked: true } }
  }));
  await service.reloadMetadata();

  expect(service.getData()).toMatchObject({
    personalError: null, metadataError: null, likedIds: ['person:restored']
  });
  await expect(service.setLiked('person:restored', false)).resolves.toMatchObject({ likedIds: [] });
});
