/** @jest-environment node */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CosPersonPreferencesService } = require('../../src/main/services/CosPersonPreferencesService');
let dir, configPath, metadataDir;
const identity = { schema: 'cos-identity-mapping/1', people: [{ person_id: 'person:a', canonical_name: 'A', liked: true }], automatic_matches: [] };
const order = { schema: 'cos-person-source-order/1', sources: [], sets: [] };
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pav-people-')); configPath = path.join(dir, 'preferences.json'); metadataDir = dir; fs.writeFileSync(path.join(dir, '人物身份.json'), JSON.stringify(identity)); fs.writeFileSync(path.join(dir, '套图顺序.json'), JSON.stringify(order)); });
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
test('missing source retains last valid data with visible stale status, independent of likes', async () => {
  const service = new CosPersonPreferencesService({ configPath, metadataDir }); await service.initialize(); fs.unlinkSync(path.join(dir, '套图顺序.json')); await service.reloadMetadata(); expect(service.getData().identity.people).toHaveLength(1); expect(service.getData().error).toBeTruthy(); expect(service.getData().likedIds).toEqual(['person:a']);
});
test('cooperative set with multiple person_ids is valid; contradictory person definition is rejected', async () => {
  fs.writeFileSync(path.join(dir, '套图顺序.json'), JSON.stringify({ ...order, sets: [{ id: 's', person_ids: ['person:a', 'person:b'], positions: [] }] })); const service = new CosPersonPreferencesService({ configPath, metadataDir }); await service.initialize(); expect(service.getData().error).toBeNull();
  fs.writeFileSync(path.join(dir, '人物身份.json'), JSON.stringify({ ...identity, people: [...identity.people, { person_id: 'person:a', canonical_name: 'Different' }] })); await service.reloadMetadata(); expect(service.getData().error).toBeTruthy(); expect(service.getData().identity.people).toHaveLength(1);
});
test('publication hash mismatch is not activated or imported as personal preferences', async () => {
  fs.writeFileSync(path.join(dir, '发布回执.json'), JSON.stringify({ schema: 'cos-library-data-publication/1', release_id: 'v2', files: [{ name: '人物身份.json', published_sha256: 'wrong' }, { name: '套图顺序.json', published_sha256: 'wrong' }] }));
  const service = new CosPersonPreferencesService({ configPath, metadataDir, requireReceipt: true }); await service.initialize(); expect(service.getData().error).toMatch(/哈希/); expect(service.getData().likedIds).toEqual([]); expect(fs.existsSync(configPath)).toBe(false);
});
