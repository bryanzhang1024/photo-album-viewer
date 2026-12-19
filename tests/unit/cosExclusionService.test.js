/** @jest-environment node */
const { execFile } = require('child_process');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { promisify } = require('util');
const { CosExclusionService, extractReleaseNo } = require('../../src/main/services/CosExclusionService');

const exec = promisify(execFile);
const legacy = Array.from({ length: 4 }, (_, index) => ({
  coser: '清水由乃',
  title: `历史作品 ${index + 1}`,
  unknown: { enabled: true, labels: ['既有'] }
}));
const original = { schema: 'cos-exclusion/1', items: legacy, unknownTopLevel: { note: '保留' } };
const entry = {
  set_id: 'CS-TEST',
  coser: '',
  cosers: [],
  release_no: 'NO.069',
  title: 'NO.069 套图',
  original_name: 'No.69',
  folder_name: '临时目录',
  source_keys: [],
  merged_sources: [{ original_name: '合并来源', unknown: true }]
};
const noLock = (_lockPath, operation) => operation();

let metadataDir;
let listPath;
let service;

beforeEach(async () => {
  metadataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cos-exclusion-test-'));
  listPath = path.join(metadataDir, '不保留清单.json');
  await fs.writeFile(listPath, JSON.stringify(original));
  service = new CosExclusionService({
    metadataDir,
    lockExecutor: noLock,
    now: () => new Date('2026-12-19T00:00:00Z')
  });
});

afterEach(async () => {
  await fs.rm(metadataDir, { recursive: true, force: true });
});

async function readList() {
  return JSON.parse(await fs.readFile(listPath, 'utf8'));
}

test('pending/committed 保留旧条目、未知字段和合并来源，同一 op_id 幂等', async () => {
  const { opId, entry: pending } = await service.beginPending(entry);
  expect(opId).toMatch(/^[0-9a-f-]{36}$/);
  expect(pending).toEqual({
    ...entry, op_id: opId, status: 'pending', action: 'user_deleted', video_301_status: 'untouched',
    recorded_at: '2026-12-19T00:00:00.000Z', reason: '用户在 Viewer 中删除，后续增量勿再下载入库'
  });
  expect(await readList()).toEqual({ ...original, items: [...legacy, pending] });
  await service.commitPending(opId);
  const committed = { ...pending, status: 'committed' };
  expect(await service.beginPending({ ...entry, op_id: opId })).toEqual({ opId, entry: committed });
  await service.rollbackPending(opId);
  expect(await readList()).toEqual({ ...original, items: [...legacy, committed] });
});

test('串行入队；回滚只移除自身 pending，不覆盖其他写入', async () => {
  const [first, second] = await Promise.all([
    service.beginPending(entry),
    service.beginPending({ ...entry, set_id: 'CS-SECOND' })
  ]);
  const snapshot = await readList();
  const external = { coser: '另一个写入者', op_id: 'external', status: 'pending', unknown: [1, 2] };
  await fs.writeFile(listPath, JSON.stringify({ ...snapshot, items: [...snapshot.items, external] }));
  await service.rollbackPending(first.opId);
  expect(await readList()).toEqual({ ...original, items: [...legacy, second.entry, external] });
});

test('保留未知字段里的 Python 大整数和高精度小数原值', async () => {
  await fs.writeFile(listPath, '{"schema":"cos-exclusion/1","unknown":9007199254740993,"items":[{"fraction":0.1234567890123456789}]}');
  const { opId } = await service.beginPending(entry);
  await service.commitPending(opId);
  const output = await fs.readFile(listPath, 'utf8');
  expect(output).toContain('"unknown": 9007199254740993');
  expect(output).toContain('"fraction": 0.1234567890123456789');
});

test.each([
  ['{broken', /JSON 已损坏/],
  ['{"schema":"cos-exclusion/2","items":[]}', /schema 不受支持/],
  ['{"schema":"cos-exclusion/1","items":{}}', /items 必须为对象数组/],
  ['{"schema":"cos-exclusion/1","items":[null]}', /items 必须为对象数组/],
  ['{"schema":"cos-exclusion/1","items":[9007199254740993]}', /items 必须为对象数组/]
])('非法清单保持原件不动：%s', async (contents, error) => {
  await fs.writeFile(listPath, contents);
  await expect(service.beginPending(entry)).rejects.toThrow(error);
  expect(await fs.readFile(listPath, 'utf8')).toBe(contents);
  expect(await fs.readdir(metadataDir)).toEqual(['不保留清单.json']);
});

test('缺失清单和缺失管理目录都拒绝创建空清单', async () => {
  await fs.unlink(listPath);
  await expect(service.beginPending(entry)).rejects.toThrow(/检查管理卷与清单/);
  const missingDir = path.join(metadataDir, 'missing');
  await expect(new CosExclusionService({ metadataDir: missingDir }).beginPending(entry))
    .rejects.toThrow(/检查管理卷与清单/);
  expect(await fs.readdir(metadataDir)).toEqual([]);
});

test('写入失败后保留原清单，并清理临时文件', async () => {
  const failingFs = { ...fs, rename: jest.fn().mockRejectedValue(Object.assign(new Error('read-only'), { code: 'EROFS' })) };
  const failingService = new CosExclusionService({ metadataDir, fs: failingFs, lockExecutor: noLock });
  await expect(failingService.beginPending(entry)).rejects.toThrow(/检查管理卷与清单/);
  expect(await readList()).toEqual(original);
  expect(await fs.readdir(metadataDir)).toEqual(['不保留清单.json']);
});

test.each([
  ['NO.069', 'NO.069'], ['No.69', 'NO.069'], ['中文 no 8', 'NO.008'],
  ['NO.0069', 'NO.0069'], ['No.０６９', 'NO.069'], ['NO.12345', null],
  ['2026-12-19 82P 0069', null], ['abcNO.69', null], ['KNO.69', null]
])('发行号解析 %s → %s', (input, expected) => {
  expect(extractReleaseNo(input)).toBe(expected);
});

test('真实 Python fcntl.flock 在 Node 事务期间不可抢锁，完成后沿用同 inode', async () => {
  const lockPath = path.join(metadataDir, '.cos-exclusion.lock');
  const python = `
import fcntl
import sys
with open(sys.argv[1], 'a+b') as lock:
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        print('acquired')
    except BlockingIOError:
        print('busy')
`;
  const probe = async () => (await exec('python3', ['-c', python, lockPath])).stdout.trim();
  expect(await probe()).toBe('acquired');
  const before = await fs.stat(lockPath);
  const observingFs = {
    ...fs,
    readFile: async (...args) => {
      expect(await probe()).toBe('busy');
      return fs.readFile(...args);
    }
  };
  await new CosExclusionService({ metadataDir, fs: observingFs }).beginPending(entry);
  expect(await probe()).toBe('acquired');
  const after = await fs.stat(lockPath);
  expect([after.dev, after.ino]).toEqual([before.dev, before.ino]);
});
