const fs = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const run = promisify(execFile);
const CONVERTED_FORMATS = new Set(['.tif', '.tiff', '.heic', '.heif']);
const pending = new Map();
let temporarySequence = 0;

// Only derived browser previews are written; callers authorize the original path first.
async function resolveBrowserImage(source, cacheDirectory, cache, { retry = false } = {}) {
  if (!CONVERTED_FORMATS.has(path.extname(source).toLowerCase())) return source;
  if (cache?.cacheDirError && !await cache.ensureCacheDir()) return source;
  const generation = cache?.cacheGeneration;
  const assertCurrent = () => {
    if (cache && generation !== cache.cacheGeneration) throw new Error('Preview cache was cleared');
  };
  if (cache?.cacheClear) await cache.cacheClear;
  assertCurrent();
  const stat = await fs.stat(source);
  assertCurrent();
  const key = crypto.createHash('sha256').update(`${source}\0${stat.size}\0${stat.mtimeMs}`).digest('hex');
  const target = path.join(cacheDirectory, `${key}.png`);
  const existing = pending.get(target);
  if (existing && existing.generation === generation) {
    const result = await existing.promise;
    assertCurrent();
    if (retry && !existing.retry) return resolveBrowserImage(source, cacheDirectory, cache, { retry });
    return result;
  }
  const task = (async () => {
    const hit = await fs.access(target).then(() => true, () => false);
    assertCurrent();
    if (hit) {
      if (!retry) return target;
      // On decode failure, validate the pixels, not just the header or nonzero
      // length. A delayed retry from another window can reuse the repaired file.
      const usable = await require('sharp')(target).stats().then(() => true, () => false);
      assertCurrent();
      if (usable) return target;
      const removeBroken = () => fs.unlink(target).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (cache) {
        if (!await cache.mutateCache(generation, target, removeBroken)) assertCurrent();
      } else {
        await removeBroken();
      }
    }
    await fs.mkdir(cacheDirectory, { recursive: true });
    assertCurrent();
    const temporary = `${target}.${process.pid}.${++temporarySequence}.tmp.png`;
    try {
      try {
        await require('sharp')(source).rotate().png().toFile(temporary);
      } catch (error) {
        assertCurrent();
        if (process.platform !== 'darwin') throw error;
        await run('/usr/bin/sips', ['-s', 'format', 'png', source, '--out', temporary], { timeout: 30000 });
      }
      // Reject incomplete system conversion before publishing it.
      assertCurrent();
      await require('sharp')(temporary).metadata();
      if (cache) {
        if (!await cache.publishCacheFile(temporary, target, generation)) assertCurrent();
      } else {
        await fs.rename(temporary, target);
      }
      return target;
    } finally {
      await fs.unlink(temporary).catch(() => {});
    }
  })();
  const entry = { generation, promise: task, retry };
  pending.set(target, entry);
  try {
    const result = await task;
    assertCurrent();
    return result;
  } finally {
    if (pending.get(target) === entry) pending.delete(target);
  }
}
module.exports = { resolveBrowserImage };
