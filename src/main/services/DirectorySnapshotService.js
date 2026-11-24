const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { SUPPORTED_FORMATS } = require('./FileSystemService');
const {
  DIRECTORY_CONTRACT_VERSION,
  validateDirectoryLevelRequestV1,
  validateDirectorySnapshotV1
} = require('../../common/contracts/directory-contract-v1');
const {
  getRootPathFlavor,
  joinPortableRelativePath,
  splitPortableRelativePath
} = require('../../common/path-codec');

const ROOT_COMPLETENESS_FIELDS = ['entries', 'directMedia', 'children'];
const CHILD_COMPLETENESS_FIELDS = ['directMedia', 'children'];
const MISSING_ERROR_CODES = new Set(['ENOENT', 'ENOTDIR']);
const DEFAULT_CONCURRENCY_LIMIT = 5;

function normalizeConcurrencyLimit(limit) {
  const numericLimit = Number(limit);
  if (!Number.isFinite(numericLimit)) return DEFAULT_CONCURRENCY_LIMIT;
  return Math.max(1, Math.min(8, Math.trunc(numericLimit)));
}

function createScheduler(limit) {
  const max = normalizeConcurrencyLimit(limit);
  let active = 0;
  const queue = [];
  const drain = () => {
    while (active < max && queue.length > 0) {
      const { task, resolve, reject } = queue.shift();
      active += 1;
      Promise.resolve().then(task).then(resolve, reject).finally(() => {
        active -= 1;
        drain();
      });
    }
  };
  return (task) => new Promise((resolve, reject) => {
    queue.push({ task, resolve, reject });
    drain();
  });
}

async function forEachWithConcurrency(items, limit, iteratee) {
  const itemCount = items.length;
  const workerCount = Math.min(normalizeConcurrencyLimit(limit), itemCount);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < itemCount) {
      const index = nextIndex;
      nextIndex += 1;
      await iteratee(items[index], index);
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
}

function naturalCompare(left, right) {
  const primary = left.localeCompare(right, 'en', { numeric: true, sensitivity: 'base' });
  if (primary !== 0) return primary;
  return left === right ? 0 : (left < right ? -1 : 1);
}

function createCodedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function mapDirectoryStatus(error) {
  return MISSING_ERROR_CODES.has(error?.code) ? 'missing' : 'unreadable';
}

function createUnavailableRootError(sourceError) {
  const error = new Error(sourceError?.message || 'Directory is unavailable');
  if (typeof sourceError?.code === 'string') error.code = sourceError.code;
  error.directoryStatus = mapDirectoryStatus(sourceError);
  return error;
}

function setCompletenessPartial(completeness, fields) {
  for (const field of fields) completeness[field] = 'partial';
}

function createApproximate(status, completeness, facts, coverSamples, observedAt) {
  const unavailable = status !== 'ready';
  const values = Object.values(completeness);
  const allComplete = values.every((value) => value === 'complete');
  const hasPartial = values.includes('partial');
  const hasPositiveEvidence = facts.directMediaCount > 0 || coverSamples.length > 0;

  let hasDescendantMedia = 'unknown';
  if (!unavailable && hasPositiveEvidence) {
    hasDescendantMedia = 'yes';
  } else if (!unavailable && allComplete
    && facts.directMediaCount === 0 && facts.childDirectoryCount === 0) {
    hasDescendantMedia = 'no';
  }

  return {
    coverSamples,
    hasDescendantMedia,
    observedAt,
    truncated: unavailable || hasPartial || facts.childDirectoryCount > 0
  };
}

function createMediaEntry(name, relativePath, stats) {
  if (!Number.isFinite(stats?.size) || stats.size < 0 || !Number.isFinite(stats?.mtimeMs)) {
    return null;
  }
  return {
    relativePath,
    name,
    size: stats.size,
    mtimeMs: stats.mtimeMs
  };
}

function createDirectorySnapshotService({
  fsApi = fs.promises,
  now = () => Date.now(),
  makeRevision = () => `snap_${crypto.randomUUID()}`,
  supportedFormats = SUPPORTED_FORMATS,
  snapshotCacheLimit = 24
} = {}) {
  // 目录快照缓存：目录 mtime 不变就直接返回上次结果（目录 mtime 会在增删改名时变化）
  const snapshotCache = new Map();
  const inFlightScans = new Map();
  const activeScans = new Set();
  let scanSequence = 0;
  const mediaExtensions = new Set(
    Array.from(supportedFormats, (extension) => String(extension).toLowerCase())
  );

  function resolveDirectoryLocatorV1(request) {
    const validation = validateDirectoryLevelRequestV1(request);
    if (!validation.valid) {
      throw createCodedError('INVALID_REQUEST', 'Invalid directory level request');
    }

    const pathFlavor = getRootPathFlavor(request.runtimeSource.rootPath);
    const pathApi = pathFlavor === 'win32' ? path.win32 : path.posix;
    const segments = splitPortableRelativePath(request.ref.relativePath);
    const resolvedRoot = pathApi.resolve(request.runtimeSource.rootPath);
    const resolvedTarget = pathApi.resolve(pathApi.join(resolvedRoot, ...segments));
    const relative = pathApi.relative(resolvedRoot, resolvedTarget);
    const outside = pathApi.isAbsolute(relative)
      || relative === '..'
      || relative.startsWith(`..${pathApi.sep}`);

    if (outside) {
      throw createCodedError('PATH_OUTSIDE_SOURCE', 'Directory path is outside its source');
    }

    return {
      ref: {
        sourceId: request.ref.sourceId,
        relativePath: request.ref.relativePath
      },
      absolutePath: resolvedTarget,
      name: pathApi.basename(resolvedTarget) || pathApi.parse(resolvedTarget).root,
      pathFlavor
    };
  }

  async function readDirectoryMtime(absolutePath) {
    try {
      const stats = await fsApi.stat(absolutePath);
      return Number.isFinite(stats?.mtimeMs) ? stats.mtimeMs : null;
    } catch (_error) {
      return null;
    }
  }

  function scanDirectorySnapshot(locator, options = {}) {
    const forceRefresh = options.useCache === false;
    const concurrencyLimit = normalizeConcurrencyLimit(options.concurrencyLimit);
    // 相同绝对路径可以属于不同来源，快照中的引用和相对路径不能混用。
    const cacheKey = JSON.stringify([
      locator.absolutePath, locator.pathFlavor, locator.name,
      locator.ref.sourceId, locator.ref.relativePath
    ]);
    const scanKey = JSON.stringify([cacheKey, concurrencyLimit]);
    const pending = inFlightScans.get(scanKey);
    // 强刷完成后，即使旧扫描尚未结束，也不能让新调用拿到旧结果。
    if (!forceRefresh && pending && !pending.invalidated
      && !(snapshotCache.get(cacheKey)?.sequence > pending.sequence)) {
      return pending.promise;
    }

    const active = { absolutePath: locator.absolutePath, sequence: ++scanSequence, invalidated: false };
    activeScans.add(active);
    active.promise = scan(locator, cacheKey, active, concurrencyLimit, forceRefresh).finally(() => {
      activeScans.delete(active);
      if (inFlightScans.get(scanKey) === active) inFlightScans.delete(scanKey);
    });
    if (!forceRefresh) inFlightScans.set(scanKey, active);
    return active.promise;
  }

  function invalidateParent(absolutePath, pathApi, mtimeMs, force) {
    const parent = pathApi.dirname(absolutePath);
    if (parent === absolutePath) return;
    const name = pathApi.basename(absolutePath);
    for (const [key, cached] of snapshotCache) {
      if (cached.snapshot.locator.absolutePath !== parent) continue;
      const child = cached.snapshot.children.find(entry => entry.name === name);
      if (force || child?.status !== 'ready' || child.mtimeMs !== mtimeMs) {
        snapshotCache.delete(key);
      }
    }
    // 不让并发中较早读取过子目录的父快照重新写回。
    for (const active of activeScans) {
      if (active.absolutePath === parent) active.invalidated = true;
    }
  }

  async function scan(locator, cacheKey, active, concurrencyLimit, forceRefresh) {
    const { sequence } = active;
    const pathApi = locator.pathFlavor === 'win32' ? path.win32 : path.posix;
    const directoryMtimeMs = await readDirectoryMtime(locator.absolutePath);
    const cachedBeforeRead = snapshotCache.get(cacheKey);
    if (!forceRefresh && !active.invalidated && directoryMtimeMs !== null
      && cachedBeforeRead?.mtimeMs === directoryMtimeMs) {
      // 命中后挪到末尾，保持 LRU
      snapshotCache.delete(cacheKey);
      snapshotCache.set(cacheKey, cachedBeforeRead);
      return cachedBeforeRead.snapshot;
    }

    const schedule = createScheduler(concurrencyLimit);
    const readDirectory = (target) => schedule(() => fsApi.readdir(target, { withFileTypes: true }));
    const readStats = (target) => schedule(() => fsApi.stat(target));

    // readdir 若能直接给出类型（生产环境），子目录里的每个文件就不必再 stat；
    // 测试或降级实现返回字符串时退回逐个 stat，行为保持不变。
    const hasDirentTypes = (entries) => (
      Array.isArray(entries)
      && entries.length > 0
      && entries[0]
      && typeof entries[0].isDirectory === 'function'
    );
    const observedAt = now();
    const revision = makeRevision();

    function isSupportedMedia(name) {
      return mediaExtensions.has(pathApi.extname(name).toLowerCase());
    }

    async function inspectEntry(parentAbsolutePath, parentRelativePath, name, dirent = null) {
      let relativePath;
      try {
        relativePath = joinPortableRelativePath(parentRelativePath, name);
      } catch (error) {
        if (error?.code === 'INVALID_RELATIVE_PATH') return { kind: 'skipped' };
        throw error;
      }

      const absolutePath = pathApi.join(parentAbsolutePath, name);
      const knownType = dirent
        ? (dirent.isDirectory() ? 'directory' : (dirent.isFile() ? 'file' : 'other'))
        : null;
      // 已知类型时不再为「其他文件」白做一次 stat；目录/图片仍要 stat 拿 mtime/size
      if (knownType === 'other') return { kind: 'other' };
      if (knownType === 'file' && !isSupportedMedia(name)) return { kind: 'other' };

      let stats;
      try {
        stats = await readStats(absolutePath);
      } catch (_error) {
        return { kind: 'unknown' };
      }

      if (stats.isDirectory()) {
        return {
          kind: 'directory',
          name,
          relativePath,
          absolutePath,
          mtimeMs: Number.isFinite(stats.mtimeMs) ? stats.mtimeMs : null
        };
      }
      if (!stats.isFile() || !isSupportedMedia(name)) {
        return { kind: 'other' };
      }

      const media = createMediaEntry(name, relativePath, stats);
      return media ? { kind: 'media', media } : { kind: 'unknown' };
    }

    async function scanChildFast(candidate, entries) {
      const completeness = { directMedia: 'complete', children: 'complete' };
      const mediaRelativePaths = [];
      let childDirectoryCount = 0;
      for (const entry of entries) {
        if (entry.isDirectory()) {
          childDirectoryCount += 1;
          continue;
        }
        if (!entry.isFile() || !isSupportedMedia(entry.name)) continue;
        try {
          mediaRelativePaths.push(joinPortableRelativePath(candidate.relativePath, entry.name));
        } catch (error) {
          if (error?.code === 'INVALID_RELATIVE_PATH') {
            setCompletenessPartial(completeness, CHILD_COMPLETENESS_FIELDS);
            continue;
          }
          throw error;
        }
      }
      mediaRelativePaths.sort(naturalCompare);
      const facts = {
        directMediaCount: mediaRelativePaths.length,
        childDirectoryCount
      };
      return {
        ref: { sourceId: locator.ref.sourceId, relativePath: candidate.relativePath },
        name: candidate.name,
        status: 'ready',
        completeness,
        facts,
        ...(Number.isFinite(candidate.mtimeMs) ? { mtimeMs: candidate.mtimeMs } : {}),
        approximate: createApproximate(
          'ready',
          completeness,
          facts,
          mediaRelativePaths.slice(0, 4),
          observedAt
        )
      };
    }

    async function scanChild(candidate) {
      const unavailableCompleteness = { directMedia: 'partial', children: 'partial' };
      let entryNames;
      try {
        entryNames = await readDirectory(candidate.absolutePath);
        if (hasDirentTypes(entryNames)) {
          return scanChildFast(candidate, entryNames);
        }
      } catch (error) {
        const status = mapDirectoryStatus(error);
        const facts = { directMediaCount: 0, childDirectoryCount: 0 };
        return {
          ref: { sourceId: locator.ref.sourceId, relativePath: candidate.relativePath },
          name: candidate.name,
          status,
          completeness: unavailableCompleteness,
          facts,
          ...(Number.isFinite(candidate.mtimeMs) ? { mtimeMs: candidate.mtimeMs } : {}),
          approximate: createApproximate(
            status,
            unavailableCompleteness,
            facts,
            [],
            observedAt
          )
        };
      }

      const completeness = { directMedia: 'complete', children: 'complete' };
      const directMedia = [];
      let childDirectoryCount = 0;
      await forEachWithConcurrency(entryNames, concurrencyLimit, async (name) => {
        const entry = await inspectEntry(
          candidate.absolutePath,
          candidate.relativePath,
          name
        );
        if (entry.kind === 'media') directMedia.push(entry.media);
        if (entry.kind === 'directory') childDirectoryCount += 1;
        if (entry.kind === 'skipped' || entry.kind === 'unknown') {
          setCompletenessPartial(completeness, CHILD_COMPLETENESS_FIELDS);
        }
      });
      directMedia.sort((left, right) => naturalCompare(left.relativePath, right.relativePath));
      const facts = {
        directMediaCount: directMedia.length,
        childDirectoryCount
      };
      const coverSamples = directMedia.slice(0, 4).map((media) => media.relativePath);

      return {
        ref: { sourceId: locator.ref.sourceId, relativePath: candidate.relativePath },
        name: candidate.name,
        status: 'ready',
        completeness,
        facts,
        ...(Number.isFinite(candidate.mtimeMs) ? { mtimeMs: candidate.mtimeMs } : {}),
        approximate: createApproximate('ready', completeness, facts, coverSamples, observedAt)
      };
    }

    let entryNames;
    try {
      entryNames = await readDirectory(locator.absolutePath);
    } catch (error) {
      if (MISSING_ERROR_CODES.has(error?.code)) {
        invalidateParent(locator.absolutePath, pathApi, null, true);
      }
      throw createUnavailableRootError(error);
    }
    const rootHasTypes = hasDirentTypes(entryNames);

    const completeness = { entries: 'complete', directMedia: 'complete', children: 'complete' };
    const directMedia = [];
    const childCandidates = [];
    await forEachWithConcurrency(entryNames, concurrencyLimit, async (entryOrName) => {
      const name = rootHasTypes ? entryOrName.name : entryOrName;
      const dirent = rootHasTypes ? entryOrName : null;
      const entry = await inspectEntry(locator.absolutePath, locator.ref.relativePath, name, dirent);
      if (entry.kind === 'media') directMedia.push(entry.media);
      if (entry.kind === 'directory') childCandidates.push(entry);
      if (entry.kind === 'skipped' || entry.kind === 'unknown') {
        setCompletenessPartial(completeness, ROOT_COMPLETENESS_FIELDS);
      }
    });

    directMedia.sort((left, right) => naturalCompare(left.relativePath, right.relativePath));
    const children = [];
    await forEachWithConcurrency(childCandidates, concurrencyLimit, async (candidate) => {
      children.push(await scanChild(candidate));
    });
    children.sort((left, right) => naturalCompare(left.name, right.name));
    const facts = {
      directMediaCount: directMedia.length,
      childDirectoryCount: children.length
    };
    const coverSamples = [...new Set([
      ...directMedia.map((media) => media.relativePath),
      ...children.flatMap((child) => child.approximate.coverSamples)
    ])].sort(naturalCompare).slice(0, 4);
    // Canonical roots allow the home feed to identify overlapping sources and aliases.
    const realPath = locator.ref.relativePath === '' && typeof fsApi.realpath === 'function'
      ? await fsApi.realpath(locator.absolutePath).catch(() => null)
      : null;
    const snapshot = {
      contractVersion: DIRECTORY_CONTRACT_VERSION,
      ref: { sourceId: locator.ref.sourceId, relativePath: locator.ref.relativePath },
      locator: { absolutePath: locator.absolutePath, ...(realPath ? { realPath } : {}) },
      ...(directoryMtimeMs !== null ? { mtimeMs: directoryMtimeMs } : {}),
      name: locator.name,
      status: 'ready',
      observedAt,
      revision,
      completeness,
      facts,
      directMedia,
      children,
      approximate: createApproximate('ready', completeness, facts, coverSamples, observedAt)
    };

    if (!validateDirectorySnapshotV1(snapshot).valid) {
      throw createCodedError('INVALID_RESPONSE', 'Invalid directory snapshot');
    }
    invalidateParent(locator.absolutePath, pathApi, directoryMtimeMs, forceRefresh);
    const cached = snapshotCache.get(cacheKey);
    // An older scan may finish after a forced refresh of the same directory.
    if (!active.invalidated && (directoryMtimeMs !== null || forceRefresh) && !(cached?.sequence > sequence)) {
      snapshotCache.delete(cacheKey);
      if (directoryMtimeMs !== null) {
        snapshotCache.set(cacheKey, { mtimeMs: directoryMtimeMs, snapshot, sequence });
      }
      if (snapshotCache.size > snapshotCacheLimit) {
        const oldestKey = snapshotCache.keys().next().value;
        snapshotCache.delete(oldestKey);
      }
    }
    return snapshot;
  }

  return { resolveDirectoryLocatorV1, scanDirectorySnapshot };
}

const defaultService = createDirectorySnapshotService();

module.exports = {
  createDirectorySnapshotService,
  resolveDirectoryLocatorV1: defaultService.resolveDirectoryLocatorV1,
  scanDirectorySnapshot: defaultService.scanDirectorySnapshot
};
