/** @jest-environment node */

const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { CosCharacterPreferencesService } = require('../../src/main/services/CosCharacterPreferencesService');

const miku = 'character:初音未来';
const rin = 'character:镜音铃';
let fixture;
let configPath;
const service = (options) => new CosCharacterPreferencesService({ configPath, ...options });
const json = (...pinnedIds) => JSON.stringify({ version: 1, pinnedIds });

beforeEach(async () => {
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'cos-character-pins-'));
  configPath = path.join(fixture, 'character.json');
});
afterEach(() => fs.rm(fixture, { recursive: true, force: true }));

test('首次空状态、幂等初始化和写入、重启后保留置顶', async () => {
  const preferences = service();
  const empty = { pinnedIds: [], error: null, loaded: true, revision: 1 };
  await expect(preferences.initialize()).resolves.toEqual(empty);
  await expect(preferences.initialize()).resolves.toEqual(empty);
  await expect(preferences.setPinned(miku, false)).resolves.toEqual(empty);
  expect(await fs.readdir(fixture)).toEqual([]);
  const pinned = await preferences.setPinned(miku, true);
  expect(pinned).toEqual({ ...empty, pinnedIds: [miku], revision: 2 });
  await expect(preferences.setPinned(miku, true)).resolves.toEqual(pinned);
  expect(JSON.parse(await fs.readFile(configPath, 'utf8'))).toEqual({ version: 1, pinnedIds: [miku] });
  await expect(service().initialize()).resolves.toEqual({ ...pinned, revision: 1 });
  await expect(preferences.setPinned(miku, false)).resolves.toEqual({ ...empty, revision: 3 });
});

test('并行置顶和重读串行完成，不丢写入，也不会暴露可变快照', async () => {
  const preferences = service();
  await preferences.initialize();
  const [first, second] = await Promise.all([
    preferences.setPinned(miku, true), preferences.setPinned(rin, true)
  ]);
  expect(first).toMatchObject({ pinnedIds: [miku], revision: 2 });
  expect(second).toMatchObject({ pinnedIds: [miku, rin], revision: 3 });
  const [reading, removal] = await Promise.all([
    preferences.reload(), preferences.setPinned(miku, false)
  ]);
  expect(reading).toMatchObject({ pinnedIds: [miku, rin], revision: 4 });
  expect(removal).toMatchObject({ pinnedIds: [rin], revision: 5 });
  removal.pinnedIds.push(miku);
  expect(preferences.getData().pinnedIds).toEqual([rin]);
});

test.each([
  '{broken', 'null', '{"version":2,"pinnedIds":[]}', '{"version":1,"pinnedIds":{}}',
  ...['character:', 'character: ', 'character: 初音', 'character:初音 ', ' character:初音',
    'character:a\0b', 'coser:初音', null].map(id => json(id))
])('拒绝覆盖非法文件 %s', async (original) => {
  await fs.writeFile(configPath, original);
  const preferences = service();
  await expect(preferences.initialize()).resolves.toEqual({
    pinnedIds: [], revision: 0, loaded: false, error: expect.stringContaining('原文件已保留')
  });
  await expect(preferences.setPinned(miku, true)).rejects.toThrow('原文件已保留');
  expect(await fs.readFile(configPath, 'utf8')).toBe(original);
  await fs.writeFile(configPath, json(rin, miku, rin));
  await expect(preferences.reload()).resolves.toEqual({
    pinnedIds: [rin, miku], revision: 1, loaded: true, error: null
  });
});

test('重读失败保留上一次成功状态，权限错误不当作空文件', async () => {
  const readFile = jest.fn(fs.readFile);
  await fs.writeFile(configPath, json(miku));
  const preferences = service({ fs: { ...fs, readFile } });
  await preferences.initialize();
  readFile.mockRejectedValueOnce(Object.assign(new Error('权限被拒绝'), { code: 'EACCES' }));
  await expect(preferences.reload()).resolves.toMatchObject({
    pinnedIds: [miku], loaded: true, revision: 1, error: expect.stringContaining('权限被拒绝')
  });
  await expect(preferences.setPinned(rin, true)).rejects.toThrow('权限被拒绝');
  await expect(preferences.reload()).resolves.toMatchObject({ pinnedIds: [miku], revision: 2, error: null });
});

test('原子替换失败会清理临时文件，不更新快照，下一次写入仍可用', async () => {
  await fs.writeFile(configPath, json(miku));
  const rename = jest.fn(fs.rename).mockRejectedValueOnce(new Error('写入失败'));
  const preferences = service({ fs: { ...fs, rename } });
  const before = await preferences.initialize();
  await expect(preferences.setPinned(rin, true)).rejects.toThrow('写入失败');
  expect(preferences.getData()).toEqual(before);
  expect(await fs.readFile(configPath, 'utf8')).toBe(json(miku));
  expect(await fs.readdir(fixture)).toEqual(['character.json']);
  await expect(preferences.setPinned(rin, true)).resolves.toMatchObject({ pinnedIds: [miku, rin], revision: 2 });
  await expect(preferences.setPinned(rin, 'false')).rejects.toThrow('无效');
  await expect(preferences.setPinned('character:  ', false)).rejects.toThrow('无效');
});
