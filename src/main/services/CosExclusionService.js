const { spawn } = require('child_process');
const { randomUUID } = require('crypto');
const fs = require('fs');
const path = require('path');
const { TextDecoder } = require('util');

const SCHEMA = 'cos-exclusion/1';
const REASON = '用户在 Viewer 中删除，后续增量勿再下载入库';

function parseExclusionJson(json) {
  // Electron's V8 exposes the original number token. Keep it when a normal
  // stringify would change it (e.g. an unknown Python integer above 2^53).
  return JSON.parse(json, (_key, value, context) => (
    typeof value === 'number' && context?.source && JSON.stringify(value) !== context.source
      ? JSON.rawJSON(context.source)
      : value
  ));
}

// Python's re.IGNORECASE extends the ASCII boundary by four letters.
// Its \d and \s also include Unicode decimal digits and Python whitespace.
const RELEASE_PATTERN = /(?<![A-Za-z0-9İıſK])[Nn][Oo]\.?[\p{Z}\u0009-\u000d\u001c-\u001f\u0085]*(\p{Nd}{1,4})(?!\p{Nd})/u;

function extractReleaseNo(text) {
  const match = typeof text === 'string' && RELEASE_PATTERN.exec(text);
  if (!match) return null;
  const digits = [...match[1]].map(digit => {
    const code = digit.codePointAt(0);
    let start = code;
    // Unicode decimal blocks are contiguous groups of 10 ordered digits.
    while (/\p{Nd}/u.test(String.fromCodePoint(start - 1))) start -= 1;
    return (code - start) % 10;
  });
  return `NO.${digits.join('').padStart(3, '0')}`;
}

const ACQUIRE_FLOCK = `
import fcntl
import sys
import time

deadline = time.monotonic() + 15
while True:
    try:
        fcntl.flock(3, fcntl.LOCK_EX | fcntl.LOCK_NB)
        break
    except BlockingIOError:
        if time.monotonic() >= deadline:
            sys.exit(75)
        time.sleep(0.05)
`;

async function withExclusionLock(lockPath, operation) {
  // Share the open file description, not just the path. flock remains held
  // after Python exits because Node still owns its descriptor. Never unlink
  // this file: AgentConfig also locks this persistent inode via fcntl.flock.
  const handle = await fs.promises.open(lockPath, 'a+');
  try {
    await new Promise((resolve, reject) => {
      const helper = spawn('python3', ['-c', ACQUIRE_FLOCK], {
        stdio: ['ignore', 'ignore', 'ignore', handle.fd],
        timeout: 17000
      });
      helper.once('error', reject);
      helper.once('close', code => {
        if (code === 0) resolve();
        else reject(new Error(code === 75 ? '等待排除清单锁超时' : '无法取得排除清单锁，请检查 Python 3 与 fcntl'));
      });
    });
    return await operation();
  } finally {
    await handle.close();
  }
}

async function replaceSnapshot(fsApi, filePath, snapshot) {
  // No mkdir and no empty-list fallback: a missing management volume or
  // missing list must stop the caller before it can touch media.
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  const handle = await fsApi.open(temporaryPath, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fsApi.rename(temporaryPath, filePath);
  } catch (error) {
    await fsApi.unlink(temporaryPath).catch(() => {});
    throw error;
  }
}

class CosExclusionService {
  constructor({ metadataDir, fs: fsApi = fs.promises, lockExecutor = withExclusionLock, now = () => new Date() }) {
    this.fs = fsApi;
    this.listPath = path.join(metadataDir, '不保留清单.json');
    this.lockPath = path.join(metadataDir, '.cos-exclusion.lock');
    this.lockExecutor = lockExecutor;
    this.now = now;
    this.queue = Promise.resolve();
  }

  async readSnapshot() {
    const bytes = await this.fs.readFile(this.listPath);
    let snapshot;
    try {
      const json = typeof bytes === 'string' ? bytes
        : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      snapshot = parseExclusionJson(json);
    } catch {
      throw new Error('不保留清单的 JSON 已损坏');
    }
    if (snapshot?.schema !== SCHEMA) throw new Error('不保留清单的 schema 不受支持');
    if (!Array.isArray(snapshot.items) || snapshot.items.some(item => (
      !item || typeof item !== 'object' || Array.isArray(item) || JSON.isRawJSON?.(item)
    ))) {
      throw new Error('不保留清单的 items 必须为对象数组');
    }
    return snapshot;
  }

  transact(update) {
    const next = this.queue.then(async () => {
      try {
        return await this.lockExecutor(this.lockPath, async () => {
          const snapshot = await this.readSnapshot();
          const { changed, result } = update(snapshot);
          if (changed) await replaceSnapshot(this.fs, this.listPath, snapshot);
          return result;
        });
      } catch (error) {
        throw new Error(`无法更新不保留清单，请检查管理卷与清单：${error.message}`, { cause: error });
      }
    });
    this.queue = next.catch(() => {});
    return next;
  }

  beginPending(entry) {
    const opId = entry.op_id ?? randomUUID();
    return this.transact(snapshot => {
      if (typeof opId !== 'string' || !opId) throw new Error('排除记录缺少操作编号');
      const existing = snapshot.items.find(item => item.op_id === opId);
      if (existing) return { changed: false, result: { opId, entry: existing } };
      const record = {
        ...entry,
        op_id: opId,
        status: 'pending',
        action: 'user_deleted',
        video_301_status: 'untouched',
        recorded_at: this.now().toISOString(),
        reason: REASON
      };
      snapshot.items.push(record);
      return { changed: true, result: { opId, entry: record } };
    });
  }

  commitPending(opId) {
    return this.transact(snapshot => {
      if (typeof opId !== 'string' || !opId) throw new Error('排除记录缺少操作编号');
      const item = snapshot.items.find(item => item.op_id === opId);
      if (!item) throw new Error('找不到要提交的排除记录');
      if (item.status === 'committed') return { changed: false };
      if (item.status !== 'pending') throw new Error('排除记录不处于待提交状态');
      item.status = 'committed';
      return { changed: true };
    });
  }

  rollbackPending(opId) {
    return this.transact(snapshot => {
      if (typeof opId !== 'string' || !opId) throw new Error('排除记录缺少操作编号');
      const items = snapshot.items.filter(item => item.op_id !== opId || item.status !== 'pending');
      const changed = items.length !== snapshot.items.length;
      snapshot.items = items;
      return { changed };
    });
  }
}

module.exports = { CosExclusionService, extractReleaseNo, parseExclusionJson };
