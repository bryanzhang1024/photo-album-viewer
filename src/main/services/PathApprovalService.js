const fs = require('fs');
const path = require('path');

/**
 * 路径访问授权：维护「允许访问的根目录」白名单。
 *
 * 规则：
 *   - 所有放行判断都基于 realpath（解析符号链接后再比），避免用软链接绕过；
 *   - 目标必须等于某个根，或位于某个根之下；
 *   - 白名单为空时默认拒绝；只有用户主动选择目录（选目录、拖入）才允许登记新根；
 *   - 登记的是目录本身，不会因为目标不存在而放行。
 */
function createPathApprovalService({
  rootsFilePath,
  fsApi = fs.promises,
  logger = console,
  extraRoots = []
} = {}) {
  if (typeof rootsFilePath !== 'string' || rootsFilePath.length === 0) {
    throw new TypeError('rootsFilePath is required');
  }

  const grants = new Map();
  const injectedRoots = new Set();
  let writeTail = Promise.resolve();
  let writeSequence = 0;
  let dirty = false;
  let loaded = false;
  let loadPromise = null;

  function normalize(inputPath) {
    if (!inputPath || typeof inputPath !== 'string') return null;
    if (!path.isAbsolute(inputPath)) return null;
    return path.resolve(path.normalize(inputPath));
  }

  async function realpathOrNull(targetPath) {
    try {
      return await fsApi.realpath(targetPath);
    } catch (_error) {
      return null;
    }
  }

  function persist() {
    dirty = false;
    const temporaryPath = `${rootsFilePath}.${process.pid}.${++writeSequence}.tmp`;
    const owners = Array.from(grants, ([owner, grant]) => ({ owner, ...grant }));
    const roots = [...new Set(owners.map((grant) => grant.root))];
    const content = `${JSON.stringify({ roots, owners }, null, 2)}\n`;
    // Concurrent windows must not let an older snapshot overwrite a newer grant.
    writeTail = writeTail.then(async () => {
      await fsApi.mkdir(path.dirname(rootsFilePath), { recursive: true });
      await fsApi.writeFile(temporaryPath, content, 'utf8');
      await fsApi.rename(temporaryPath, rootsFilePath);
    }).catch(async (error) => {
      dirty = true;
      await fsApi.unlink(temporaryPath).catch(() => {});
      logger.warn('[Security] 保存允许目录失败:', error?.message || error);
    });
    return writeTail;
  }

  async function load() {
    if (loaded) return;
    if (loadPromise) return loadPromise;
    loadPromise = (async () => {
      try {
        const content = await fsApi.readFile(rootsFilePath, 'utf8');
        const parsed = JSON.parse(content);
        let droppedRootEntries = false;
        const entries = Array.isArray(parsed?.owners) ? parsed.owners
          : (Array.isArray(parsed?.roots) ? parsed.roots : []).map(root => ({ root }));
        for (const entry of entries) {
          const normalized = normalize(entry?.root);
          if (!normalized) continue;
          const configuredPath = normalize(entry.configuredPath) || normalized;
          const legacy = typeof entry.owner !== 'string' || !entry.owner;
          // Modern grants are already pinned to a real path. Do not silently
          // follow a replacement symlink when reloading them.
          const observed = (await realpathOrNull(normalized)) || normalized;
          if ([normalized, observed, configuredPath].some(isFilesystemRootPath)) {
            droppedRootEntries = true;
            continue;
          }
          const root = legacy ? observed : normalized;
          grants.set(legacy ? `legacy:${root}` : entry.owner, { root, configuredPath });
        }
        if (droppedRootEntries) await persist();
      } catch (error) {
        if (error?.code !== 'ENOENT') {
          logger.warn('[Security] 加载允许目录失败:', error?.message || error);
        }
      }
      // 仅测试环境注入：让 IPC 契约测试不必准备真实目录；生产不传这个参数
      for (const rootPath of extraRoots) {
        const normalized = normalize(rootPath);
        if (normalized) injectedRoots.add(normalized);
      }
      loaded = true;
    })();
    return loadPromise;
  }

  /** Without an explicit owner, grant ad-hoc access to the directory itself. */
  async function register(candidatePath, {
    owner, persist: shouldPersist = true, directoryOnly = false, restore = false, validateOnly = false
  } = {}) {
    await load();
    const normalized = normalize(candidatePath);
    if (!normalized || isFilesystemRootPath(normalized)) return false;
    const previous = grants.get(owner);
    if (restore && previous?.configuredPath === normalized) return true;

    let stats;
    try {
      stats = await fsApi.stat(normalized);
    } catch (error) {
      // Only callers restoring a trusted registry may provision an offline disk.
      if (!restore || !owner) {
        logger.warn('[Security] 登记目录失败:', normalized, error?.message || error);
        return false;
      }
    }
    if (stats && directoryOnly && !stats.isDirectory()) return false;
    const configuredPath = !stats || stats.isDirectory() ? normalized : path.dirname(normalized);
    const root = (await realpathOrNull(configuredPath)) || configuredPath;
    if (isFilesystemRootPath(root)) return false;
    if (validateOnly) return true;

    const key = owner || `ad-hoc:${root}`;
    let changed = previous?.root !== root || previous?.configuredPath !== configuredPath;
    if (!owner) changed = !grants.has(key);
    if (changed) grants.set(key, { root, configuredPath });
    // A legacy entry has no provenance. Adopt it when its registry owner is
    // known; keep all unmatched entries, which could be explicit ad-hoc grants.
    if (owner) {
      for (const [legacyOwner, entry] of grants) {
        if (legacyOwner.startsWith('legacy:') && (entry.root === root || entry.configuredPath === configuredPath)) {
          grants.delete(legacyOwner);
          changed = true;
        }
      }
    }
    dirty ||= changed;
    if (dirty && shouldPersist) await persist();
    return true;
  }

  async function unregister(candidatePath, { owner } = {}) {
    await load();
    let changed = false;
    if (owner) {
      changed = grants.delete(owner);
    } else {
      const normalized = normalize(candidatePath);
      if (!normalized) return false;
      const root = (await realpathOrNull(normalized)) || normalized;
      for (const [key, entry] of grants) {
        if ((key.startsWith('ad-hoc:') || key.startsWith('legacy:'))
          && (entry.root === root || entry.configuredPath === normalized)) {
          grants.delete(key);
          changed = true;
        }
      }
    }
    dirty ||= changed;
    if (dirty) await persist();
    return changed;
  }

  async function reconcileOwners(prefix, activeOwners) {
    await load();
    for (const owner of grants.keys()) {
      if (owner.startsWith(prefix) && !activeOwners.has(owner)) {
        grants.delete(owner);
        dirty = true;
      }
    }
    if (dirty) await persist();
  }

  async function isWithin(targetPath) {
    await load();
    const normalized = normalize(targetPath);
    if (!normalized) return false;
    const realTarget = (await realpathOrNull(normalized)) || normalized;
    for (const root of list()) {
      const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
      if (realTarget === root || realTarget.startsWith(prefix)) return true;
    }
    return false;
  }

  /**
   * 读取类操作使用：路径必须在已授权根内。
   * bootstrapWhenEmpty 只允许「用户主动选择目录」的入口使用。
   */
  async function assert(targetPath, { bootstrapWhenEmpty = false } = {}) {
    await load();
    const normalized = normalize(targetPath);
    if (!normalized) return false;

    if (size() === 0) {
      if (!bootstrapWhenEmpty) return false;
      return register(normalized, { persist: true });
    }
    return isWithin(normalized);
  }

  function list() {
    return [...new Set([...injectedRoots, ...Array.from(grants.values(), (grant) => grant.root)])];
  }

  function size() {
    return list().length;
  }

  return { load, register, unregister, reconcileOwners, isWithin, assert, list, size };
}

function isFilesystemRootPath(inputPath) {
  if (!inputPath || typeof inputPath !== 'string') return false;
  if (!path.isAbsolute(inputPath)) return false;
  const normalized = path.resolve(path.normalize(inputPath));
  return normalized === path.parse(normalized).root;
}

module.exports = { createPathApprovalService, isFilesystemRootPath };
