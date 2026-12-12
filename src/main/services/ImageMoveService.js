const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { getPortableRelativePath, isPortableRelativePath, resolvePortableRelativePath } = require('../../common/path-codec');

const DRAG_LIFETIME = 2 * 60_000;
const UNDO_LIFETIME = 2 * 60_000;
const STAGING_PREFIX = '.pav-move-';
const REASONS = {
  EEXIST: '目标已有同名文件',
  CHANGED: '图片已变化，请刷新后重试',
  DIRECTORY_CHANGED: '目录已变化或磁盘已断开',
  ENOENT: '文件不存在或磁盘已断开',
  ENOSPC: '目标磁盘空间不足',
  EACCES: '没有权限移动这张图片',
  EPERM: '没有权限移动这张图片',
  EROFS: '磁盘为只读',
  ENOTSUP: '目标磁盘不支持安全落位',
  EMLINK: '磁盘不支持继续安全落位',
  EOPNOTSUPP: '目标磁盘不支持安全落位',
  INTEGRITY: '副本校验失败，原图未删除',
  CANCELLED: '已取消移动',
  COS: '不能移动受 Cos 索引管理的套图内的图片',
  COS_CLIPBOARD: '不能移动受 Cos 索引管理的套图内的图片，如需拷贝请用 Cmd+V',
  SAME: '两侧是同一个文件夹',
  SAME_CLIPBOARD: '图片已在当前文件夹，无需移动',
  EMPTY_PASTE: '剪贴板中没有可粘贴的图片文件',
  EMPTY_MOVE: '剪贴板中没有可移动的图片文件',
  DIR_UNSUPPORTED: '暂不支持复制或移动文件夹',
  NOT_IMAGE: '不是支持的图片文件',
  OFFLINE: '位置未连接或来源已移除',
  DENIED: '目录不在已登记来源的授权范围内',
  EXPIRED: '这次拖拽已过期，请重新拖拽',
  UNDO_EXPIRED: '这次移动的撤销已过期',
  INVALID: '只能移到对侧当前打开的普通文件夹'
};

function fail(code) {
  return Object.assign(new Error(REASONS[code]), { code });
}

function problem(error) {
  return { code: error?.code || 'FAILED', error: REASONS[error?.code] || '无法安全移动，请检查磁盘后重试' };
}

async function maybeStat(fsApi, file) {
  return fsApi.lstat(file).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}

const sameObject = (a, b) => Boolean(a && b && a.dev === b.dev && a.ino === b.ino);
const sameFile = (a, b) => Boolean(b?.isFile() && sameObject(a, b) && a.birthtimeMs === b.birthtimeMs
  && a.size === b.size && a.mtimeMs === b.mtimeMs);

const isImageMoveStagingName = name => name.startsWith(STAGING_PREFIX) && name.length === STAGING_PREFIX.length + 6;

async function isCosMoveDirectory(directory, { findIndexedSet = () => false, fsApi = fs.promises } = {}) {
  for (let current = directory; current !== path.dirname(current); current = path.dirname(current)) {
    // An index entry still protects a set whose metadata is missing. An on-disk
    // marker also protects sets not loaded/indexed yet, without blocking 400.
    if (findIndexedSet(current) || await maybeStat(fsApi, path.join(current, 'cosset.json'))) return true;
  }
  return false;
}

async function digest(file) {
  const sha = createHash('sha256');
  for await (const chunk of fs.createReadStream(file, { flags: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW })) {
    sha.update(chunk);
  }
  return sha.digest('hex');
}

function createImageMoveService({
  getSourceRoot, findDirectoryRef = async () => null, isApproved, isManaged, isImage, fsApi = fs.promises,
  captureFavorites = async () => [], rebindFavorites = async () => {}, invalidate = () => {},
  now = Date.now
}) {
  const clients = new WeakMap();
  let mutation = Promise.resolve();

  function clientState(client) {
    if (!clients.has(client)) clients.set(client, { drag: null, operations: new Map() });
    return clients.get(client);
  }

  function exclusive(task) {
    const next = mutation.then(task);
    mutation = next.catch(() => {});
    return next;
  }

  async function resolveDirectory(ref, { allowManaged = false } = {}) {
    if (typeof ref?.sourceId !== 'string' || !isPortableRelativePath(ref.relativePath)) throw fail('INVALID');
    const source = await getSourceRoot(ref.sourceId);
    if (!source?.rootPath || source.status === 'offline' || source.online === false) throw fail('OFFLINE');
    const absolute = resolvePortableRelativePath(source.rootPath, ref.relativePath);
    const [root, real] = await Promise.all([fsApi.realpath(source.rootPath), fsApi.realpath(absolute)])
      .catch(() => { throw fail('OFFLINE'); });
    if (getPortableRelativePath(root, real) === null || !await isApproved(absolute)) throw fail('DENIED');
    const stats = await fsApi.lstat(real);
    if (!stats.isDirectory()) throw fail('INVALID');
    if (!allowManaged && await isManaged(real, absolute)) throw fail('COS');
    return { ref: { sourceId: ref.sourceId, relativePath: ref.relativePath }, absolute, real, stats, generation: source.sourceGeneration, allowManaged };
  }

  async function resolveSourceDirectory(dirAbsolute, { allowManaged = false } = {}) {
    const real = await fsApi.realpath(dirAbsolute).catch(() => { throw fail('ENOENT'); });
    const stats = await fsApi.lstat(real).catch(() => { throw fail('ENOENT'); });
    if (!stats.isDirectory()) throw fail('INVALID');
    const managed = await isManaged(real, dirAbsolute);
    if (!allowManaged && managed) throw fail('COS_CLIPBOARD');
    const ref = await findDirectoryRef(real, dirAbsolute).catch(() => null);
    if (ref) {
      try {
        return await resolveDirectory(ref, { allowManaged });
      } catch (error) {
        if (error.code === 'COS' && !allowManaged) throw fail('COS_CLIPBOARD');
      }
    }
    return { ref: null, absolute: dirAbsolute, real, stats, external: true, allowManaged };
  }

  async function verifyDirectory(directory) {
    if (directory.external) {
      const real = await fsApi.realpath(directory.real).catch(() => { throw fail('DIRECTORY_CHANGED'); });
      const stats = await fsApi.lstat(real).catch(() => { throw fail('DIRECTORY_CHANGED'); });
      if (!stats.isDirectory() || real !== directory.real || !sameObject(stats, directory.stats)) {
        throw fail('DIRECTORY_CHANGED');
      }
      if (!directory.allowManaged && await isManaged(real, directory.absolute)) throw fail('COS_CLIPBOARD');
      return;
    }
    const current = await resolveDirectory(directory.ref, { allowManaged: Boolean(directory.allowManaged) });
    if (current.generation !== directory.generation || current.real !== directory.real || current.absolute !== directory.absolute
      || !sameObject(current.stats, directory.stats)) throw fail('DIRECTORY_CHANGED');
  }

  function checkPair(from, to) {
    if (sameObject(from.stats, to.stats) || from.real === to.real) throw fail('SAME');
  }

  function activeDrag(state, ticket) {
    const drag = state.drag;
    if (!drag || drag.ticket !== ticket || now() >= drag.expires) throw fail('EXPIRED');
    return drag;
  }

  async function begin(client, ref, images) {
    const state = clientState(client);
    state.drag = null;
    try {
      if (!Array.isArray(images) || !images.length || images.length > 10_000) throw fail('INVALID');
      const drag = {
        ticket: randomUUID(), expires: now() + DRAG_LIFETIME, plans: new Map(), entries: [], skipped: []
      };
      state.drag = drag;
      drag.from = await resolveDirectory(ref);
      const names = new Set();
      for (const image of images) {
        const name = image?.name;
        if (typeof name !== 'string' || !name || name === '.' || name === '..'
          || /[/\\\0]/.test(name) || !isImage(name) || names.has(name)
          || ![image.size, image.mtimeMs].every(Number.isFinite)) throw fail('INVALID');
        names.add(name);
        try {
          const stats = await maybeStat(fsApi, path.join(drag.from.real, name));
          if (!stats?.isFile() || stats.size !== image.size || stats.mtimeMs !== image.mtimeMs
            || (image.ino !== undefined && stats.ino !== image.ino)
            || (image.dev !== undefined && stats.dev !== image.dev)) throw fail('CHANGED');
          drag.entries.push({ name, stats });
        } catch (error) {
          drag.skipped.push({ name, ...problem(error) });
        }
      }
      activeDrag(state, drag.ticket);
      if (!drag.entries.length) throw fail('CHANGED');
      return { ticket: drag.ticket };
    } catch (error) {
      return problem(error);
    }
  }

  async function preview(client, ticket, ref) {
    try {
      const state = clientState(client);
      const drag = activeDrag(state, ticket);
      await verifyDirectory(drag.from);
      const to = await resolveDirectory(ref);
      checkPair(drag.from, to);
      activeDrag(state, ticket);
      const plan = randomUUID();
      if (drag.plans.size >= 16) drag.plans.delete(drag.plans.keys().next().value);
      drag.plans.set(plan, to);
      const name = path.basename(to.absolute) || to.absolute;
      const title = name === path.basename(drag.from.absolute)
        ? path.join(path.basename(path.dirname(to.absolute)), name) : name;
      return { plan, title, count: drag.entries.length };
    } catch (error) {
      return problem(error);
    }
  }

  async function verifyFile(file, expected, checkCtime = false) {
    const current = await maybeStat(fsApi, file);
    if (!sameFile(expected, current) || (checkCtime && expected.ctimeMs !== current.ctimeMs)) throw fail('CHANGED');
    return current;
  }

  async function stageIn(directory) {
    const staging = await fsApi.mkdtemp(path.join(directory.real, STAGING_PREFIX));
    const identity = await fsApi.lstat(staging);
    const isOwned = async () => await fsApi.realpath(staging) === staging
      && sameObject(identity, await fsApi.lstat(staging));
    return { path: staging, isOwned };
  }

  async function removeVerified(directory, file, expected, beforeUnlink) {
    const stage = await stageIn(directory);
    const held = path.join(stage.path, 'held');
    let parked = false;
    try {
      if (!await stage.isOwned()) throw fail('DIRECTORY_CHANGED');
      await verifyDirectory(directory);
      await verifyFile(file, expected);
      // Park the entry in a private namespace first. If a different file
      // won a concurrent rename, verify and restore it instead of unlinking
      // an unchecked public path.
      await fsApi.rename(file, held);
      parked = true;
      await verifyFile(held, expected);
      if (beforeUnlink) await beforeUnlink();
      if (!await stage.isOwned()) throw fail('DIRECTORY_CHANGED');
      await verifyFile(held, expected);
      await fsApi.unlink(held);
      parked = false;
    } catch (error) {
      if (parked) {
        try {
          if (!await stage.isOwned()) throw fail('DIRECTORY_CHANGED');
          await verifyDirectory(directory);
          // Restoration is exclusive too: never trample a new occupant.
          await fsApi.link(held, file);
          await fsApi.unlink(held);
          parked = false;
        } catch {
          error.recoveryPath = held;
        }
      }
      throw error;
    } finally {
      if (!parked) {
        try {
          if (await stage.isOwned()) await fsApi.rmdir(stage.path);
        } catch (error) {
          if (error.code !== 'ENOENT') console.warn('无法清理图片移动暂存:', error.code);
        }
      }
    }
  }

  async function copyAcross(from, sourceFile, stats, to, check, publish) {
    // The staging directory is exclusive and on the destination volume.
    const stage = await stageIn(to);
    const temp = path.join(stage.path, 'original');
    try {
      await fsApi.copyFile(sourceFile, temp, fs.constants.COPYFILE_EXCL);
      await fsApi.utimes(temp, stats.atimeMs / 1000, stats.mtimeMs / 1000).catch(() => {});
      const copied = await fsApi.lstat(temp);
      if (!copied.isFile() || copied.size !== stats.size || await digest(sourceFile) !== await digest(temp)) {
        throw fail('INTEGRITY');
      }
      await verifyDirectory(from);
      await verifyFile(sourceFile, stats);
      const handle = await fsApi.open(temp, 'r');
      try { await handle.sync(); } finally { await handle.close(); }
      await check();
      await verifyFile(temp, copied);
      return await publish(temp, copied);
    } finally {
      // A disconnected/swapped volume must not turn cleanup into deletion
      // on a different disk mounted under the same name.
      try {
        if (await stage.isOwned()) {
          await fsApi.unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error; });
          await fsApi.rmdir(stage.path);
        }
      } catch (error) {
        if (error.code !== 'ENOENT') console.warn('无法清理图片移动暂存:', error.code);
      }
    }
  }

  async function moveFile(from, to, entry, keep, confirmCross) {
    const sourceFile = path.join(from.real, entry.name);
    let landed;
    const check = async () => {
      await verifyDirectory(from);
      await verifyDirectory(to);
      // A same-volume link changes ctime on the shared inode.
      await verifyFile(sourceFile, entry.stats, !sameObject(entry.stats, landed));
    };
    await check();
    const favorites = await captureFavorites(sourceFile, entry.stats);
    const parsed = path.parse(entry.toName || entry.name);
    let candidate = parsed.base;
    let suffix = 2;
    let destination;
    const publish = async (input, identity) => {
      while (true) {
        await check();
        destination = path.join(to.real, candidate);
        try {
          // link is an exclusive namespace operation, unlike rename().
          await fsApi.link(input, destination);
          landed = identity;
          break;
        } catch (error) {
          if (error.code !== 'EEXIST' || !keep || suffix >= 10_000) throw error;
          candidate = `${parsed.name} (${suffix++})${parsed.ext}`;
        }
      }
      await check();
      await verifyFile(destination, landed);
      if (input !== sourceFile) {
        // Flush the new name as well as the staged bytes before touching the
        // source volume. An I/O failure here leaves the original intact.
        const directory = await fsApi.open(to.real, 'r');
        try {
          if (!sameObject(to.stats, await directory.stat())) throw fail('DIRECTORY_CHANGED');
          await directory.sync();
        } finally {
          await directory.close();
        }
      }
      await removeVerified(from, sourceFile, entry.stats, async () => {
        await verifyDirectory(to);
        await verifyFile(destination, landed);
      });
      return { fromName: entry.name, toName: candidate, from, to, stats: landed, favorites };
    };
    const transfer = async () => {
      if (from.stats.dev === to.stats.dev) {
        try {
          return await publish(sourceFile, entry.stats);
        } catch (error) {
          if (landed || error.code !== 'EXDEV') throw error;
        }
      }
      await confirmCross();
      return copyAcross(from, sourceFile, entry.stats, to, check, publish);
    };
    try {
      const result = await transfer();
      // Capture ctime after unlinking both the original and any staging link.
      // Undo can then distinguish a file subsequently edited in place.
      const finalStats = await verifyFile(destination, landed).catch(() => null);
      if (finalStats) result.stats = finalStats;
      return result;
    } catch (error) {
      if (landed) {
        try {
          // Leave the verified copy in place if the original is no longer
          // verifiable (disconnect, concurrent rename, etc.).
          await verifyDirectory(from);
          await verifyFile(sourceFile, entry.stats);
          await removeVerified(to, destination, landed);
        } catch (cleanupError) {
          error.copyLeft = true;
          error.recoveryPath ||= cleanupError.recoveryPath;
        }
      }
      throw error;
    }
  }

  const publicEntry = ({ fromName, toName }) => ({ fromName, toName });
  const publicDirectory = (directory) => (directory ? { ...(directory.ref || {}), absolute: directory.absolute, real: directory.real } : null);
  const describe = (from, to, moved, skipped, pending, extra = {}) => ({
    from: publicDirectory(from), to: publicDirectory(to),
    moved: moved.map(publicEntry), skipped, favoritesPending: pending.length,
    ...extra
  });

  async function copyFile(from, to, entry, keep) {
    const sourceFile = path.join(from.real, entry.name);
    const check = async () => {
      await verifyDirectory(from);
      await verifyDirectory(to);
      await verifyFile(sourceFile, entry.stats);
    };
    await check();
    const parsed = path.parse(entry.toName || entry.name);
    let candidate = parsed.base;
    let suffix = 2;
    let destination;
    const stage = await stageIn(to);
    const temp = path.join(stage.path, 'original');
    try {
      await fsApi.copyFile(sourceFile, temp, fs.constants.COPYFILE_EXCL);
      await fsApi.utimes(temp, entry.stats.atimeMs / 1000, entry.stats.mtimeMs / 1000).catch(() => {});
      const copied = await fsApi.lstat(temp);
      if (!copied.isFile() || copied.size !== entry.stats.size || await digest(sourceFile) !== await digest(temp)) {
        throw fail('INTEGRITY');
      }
      await check();
      const handle = await fsApi.open(temp, 'r');
      try { await handle.sync(); } finally { await handle.close(); }
      await verifyFile(temp, copied);
      while (true) {
        await check();
        destination = path.join(to.real, candidate);
        try {
          await fsApi.link(temp, destination);
          break;
        } catch (error) {
          if (error.code !== 'EEXIST' || !keep || suffix >= 10_000) throw error;
          candidate = `${parsed.name} (${suffix++})${parsed.ext}`;
        }
      }
      const directory = await fsApi.open(to.real, 'r');
      try {
        if (!sameObject(to.stats, await directory.stat())) throw fail('DIRECTORY_CHANGED');
        await directory.sync();
      } finally {
        await directory.close();
      }
      const finalStats = await verifyFile(destination, copied).catch(() => copied);
      return { fromName: entry.name, toName: candidate, from, to, stats: finalStats, favorites: [] };
    } finally {
      try {
        if (await stage.isOwned()) {
          await fsApi.unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error; });
          await fsApi.rmdir(stage.path);
        }
      } catch (error) {
        if (error.code !== 'ENOENT') console.warn('无法清理图片复制暂存:', error.code);
      }
    }
  }

  async function syncFavorites(entry) {
    if (!entry.favorites.length || !entry.to?.ref) return;
    await verifyDirectory(entry.to);
    const real = path.join(entry.to.real, entry.toName);
    await verifyFile(real, entry.stats);
    await rebindFavorites(entry.favorites, {
      sourceId: entry.to.ref.sourceId,
      relativePath: [entry.to.ref.relativePath, entry.toName].filter(Boolean).join('/'),
      path: path.join(entry.to.absolute, entry.toName),
      albumPath: entry.to.absolute,
      name: entry.toName,
      stats: entry.stats
    });
  }

  async function transferPaths(client, targetRef, inputPaths, options = {}) {
    const mode = options.mode === 'move' ? 'move' : 'copy';
    const { chooseConflict, confirmCross } = options;
    return exclusive(async () => {
      try {
        const to = await resolveDirectory(targetRef);
        if (!Array.isArray(inputPaths) || !inputPaths.length) {
          throw fail(mode === 'move' ? 'EMPTY_MOVE' : 'EMPTY_PASTE');
        }
        const seen = new Set();
        const entries = [];
        const skipped = [];
        const sourceDirCache = new Map();
        for (const rawPath of inputPaths) {
          if (typeof rawPath !== 'string' || !path.isAbsolute(rawPath)) continue;
          const normalized = path.normalize(rawPath);
          if (seen.has(normalized)) continue;
          seen.add(normalized);
          const displayName = path.basename(normalized) || normalized;
          try {
            const realFile = await fsApi.realpath(normalized).catch(() => { throw fail('ENOENT'); });
            const stats = await maybeStat(fsApi, realFile);
            if (!stats) throw fail('ENOENT');
            if (stats.isDirectory()) throw fail('DIR_UNSUPPORTED');
            if (!stats.isFile()) throw fail('NOT_IMAGE');
            const name = path.basename(realFile);
            if (!isImage(name)) throw fail('NOT_IMAGE');
            const dirAbsolute = path.dirname(normalized);
            const dirReal = path.dirname(realFile);
            const cacheKey = `${dirReal}::${mode}`;
            let from = sourceDirCache.get(cacheKey);
            if (!from) {
              from = await resolveSourceDirectory(dirAbsolute, { allowManaged: mode === 'copy' });
              sourceDirCache.set(cacheKey, from);
            }
            const sameDirectory = sameObject(from.stats, to.stats) || from.real === to.real;
            if (mode === 'move' && sameDirectory) throw fail('SAME_CLIPBOARD');
            entries.push({ name, stats, from, sameDirectory });
          } catch (error) {
            skipped.push({ name: displayName, ...problem(error) });
          }
        }
        if (!entries.length) {
          const firstCode = skipped[0]?.code;
          if (firstCode && skipped.every(item => item.code === firstCode)
            && ['COS_CLIPBOARD', 'SAME_CLIPBOARD'].includes(firstCode)) {
            return { ...problem({ code: firstCode }), mode, skipped };
          }
          const empty = problem({ code: mode === 'move' ? 'EMPTY_MOVE' : 'EMPTY_PASTE' });
          return { ...empty, mode, skipped };
        }
        let keep = false;
        const crossDirEntries = entries.filter(entry => !entry.sameDirectory);
        if (chooseConflict && crossDirEntries.length) {
          const conflicts = [];
          for (const entry of crossDirEntries) {
            if (await maybeStat(fsApi, path.join(to.real, entry.name))) conflicts.push(entry.name);
          }
          if (conflicts.length) {
            const choice = await chooseConflict(conflicts, publicDirectory(to), { mode });
            if (choice === 'cancel') throw fail('CANCELLED');
            keep = choice === 'keep';
          }
        }
        let crossConsent;
        const confirm = async (fromDir) => {
          crossConsent ??= Boolean(await confirmCross?.(publicDirectory(fromDir), publicDirectory(to)));
          if (!crossConsent) throw fail('CANCELLED');
        };
        if (mode === 'move') {
          const crossEntry = entries.find(entry => entry.from.stats.dev !== to.stats.dev);
          if (crossEntry) await confirm(crossEntry.from);
        }
        const moved = [];
        const pending = [];
        const fromMap = new Map();
        for (const entry of entries) {
          try {
            const result = mode === 'move'
              ? await moveFile(entry.from, to, entry, keep, () => confirm(entry.from))
              : await copyFile(entry.from, to, entry, entry.sameDirectory || keep);
            moved.push(result);
            fromMap.set(entry.from.real, entry.from);
            try { invalidate(mode === 'move' ? entry.from : null, to); } catch (error) {
              console.warn('未能使图片目录缓存失效:', error.code);
            }
            if (mode === 'move') {
              try { await syncFavorites(result); } catch { pending.push(result); }
            }
          } catch (error) {
            skipped.push({
              name: entry.name, ...problem(error),
              ...(error.copyLeft ? { copyLeft: true } : {}),
              ...(error.recoveryPath ? { recoveryPath: error.recoveryPath } : {})
            });
          }
        }
        const uniqueFroms = [...fromMap.values()];
        const primaryFrom = uniqueFroms[0] || entries[0]?.from || null;
        let operation = null;
        if (mode === 'move' && moved.length) {
          const state = clientState(client);
          operation = randomUUID();
          state.operations.set(operation, { from: primaryFrom, to, moved, skipped, pending, multiSource: true,
            undoExpires: now() + UNDO_LIFETIME });
          for (const [id, record] of state.operations) {
            if (id === operation || record.pending.length) continue;
            if (now() >= record.undoExpires || state.operations.size > 32) state.operations.delete(id);
          }
        }
        return {
          operation,
          mode,
          ...describe(primaryFrom, to, moved, skipped, pending, {
            froms: uniqueFroms.map(publicDirectory)
          })
        };
      } catch (error) {
        return { ...problem(error), mode };
      }
    });
  }

  async function run(from, to, entries, skipped, { chooseConflict, confirmCross }, undo = false) {
    await verifyDirectory(from);
    await verifyDirectory(to);
    checkPair(from, to);
    let keep = false;
    if (!undo && chooseConflict) {
      const conflicts = [];
      for (const { name } of entries) {
        if (await maybeStat(fsApi, path.join(to.real, name))) conflicts.push(name);
      }
      if (conflicts.length) {
        const choice = await chooseConflict(conflicts, publicDirectory(to));
        if (choice === 'cancel') throw fail('CANCELLED');
        keep = choice === 'keep';
      }
    }
    let crossConsent;
    const confirm = async () => {
      crossConsent ??= Boolean(await confirmCross?.(publicDirectory(from), publicDirectory(to)));
      if (!crossConsent) throw fail('CANCELLED');
    };
    // Known cross-volume batches ask once, before starting the first file.
    if (from.stats.dev !== to.stats.dev) await confirm();
    const moved = [];
    const pending = [];
    for (const entry of entries) {
      try {
        const result = await moveFile(from, to, entry, keep, confirm);
        moved.push(result);
        try { invalidate(from, to); } catch (error) {
          console.warn('未能使图片目录缓存失效:', error.code);
        }
        // If the forward rebind did not commit, the old record may still
        // need new evidence after undo (in particular after a cross-volume copy).
        if (entry.pendingFavorites) result.favorites.push(...entry.pendingFavorites);
        try { await syncFavorites(result); } catch { pending.push(result); }
      } catch (error) {
        skipped.push({
          name: entry.name, ...problem(error),
          ...(error.copyLeft ? { copyLeft: true } : {}),
          ...(error.recoveryPath ? { recoveryPath: error.recoveryPath } : {})
        });
      }
    }
    return { moved, skipped, pending };
  }

  async function commit(client, ticket, plan, options = {}) {
    try {
      const state = clientState(client);
      const drag = activeDrag(state, ticket);
      const to = drag.plans.get(plan);
      if (!to) throw fail('EXPIRED');
      state.drag = null;
      return await exclusive(async () => {
        const { from } = drag;
        const result = await run(from, to, drag.entries, drag.skipped, options);
        const operation = result.moved.length ? randomUUID() : null;
        if (operation) {
          state.operations.set(operation, { from, to, ...result, undoExpires: now() + UNDO_LIFETIME });
          for (const [id, record] of state.operations) {
            if (id === operation || record.pending.length) continue;
            if (now() >= record.undoExpires || state.operations.size > 32) state.operations.delete(id);
          }
        }
        return { operation, ...describe(from, to, result.moved, result.skipped, result.pending) };
      });
    } catch (error) {
      return problem(error);
    }
  }

  async function undo(client, operation, options = {}) {
    return exclusive(async () => {
      const record = clientState(client).operations.get(operation);
      try {
        if (!record?.moved.length) throw fail('EXPIRED');
        if (record.undoExpires !== undefined && now() >= record.undoExpires) throw fail('UNDO_EXPIRED');
        const { from, to } = record;
        if (!record.multiSource) {
          const entries = record.moved.map(entry => ({
            name: entry.toName,
            toName: entry.fromName,
            stats: entry.stats,
            pendingFavorites: record.pending.includes(entry) ? entry.favorites : null
          }));
          const result = await run(to, from, entries, [], options, true);
          const restored = new Set(result.moved.map(entry => entry.fromName));
          record.moved = record.moved.filter(entry => !restored.has(entry.toName));
          record.pending = record.pending.filter(entry => !restored.has(entry.toName)).concat(result.pending);
          return { operation, canUndo: record.moved.length > 0,
            ...describe(to, from, result.moved, result.skipped, record.pending) };
        }
        await verifyDirectory(to);
        let crossConsent;
        const confirm = async (targetDir) => {
          crossConsent ??= Boolean(await options.confirmCross?.(publicDirectory(to), publicDirectory(targetDir)));
          if (!crossConsent) throw fail('CANCELLED');
        };
        const crossEntry = record.moved.find(entry => entry.from && entry.from.stats.dev !== to.stats.dev);
        if (crossEntry) await confirm(crossEntry.from);
        const moved = [];
        const skipped = [];
        const pending = [];
        const targetMap = new Map();
        for (const entry of record.moved) {
          const targetDir = entry.from;
          const undoEntry = {
            name: entry.toName,
            toName: entry.fromName,
            stats: entry.stats,
            pendingFavorites: record.pending.includes(entry) ? entry.favorites : null
          };
          try {
            await verifyDirectory(targetDir);
            checkPair(to, targetDir);
            const result = await moveFile(to, targetDir, undoEntry, false, () => confirm(targetDir));
            moved.push(result);
            targetMap.set(targetDir.real, targetDir);
            try { invalidate(to, targetDir); } catch (error) {
              console.warn('未能使图片目录缓存失效:', error.code);
            }
            if (undoEntry.pendingFavorites) result.favorites.push(...undoEntry.pendingFavorites);
            try { await syncFavorites(result); } catch { pending.push(result); }
          } catch (error) {
            skipped.push({
              name: undoEntry.name, ...problem(error),
              ...(error.copyLeft ? { copyLeft: true } : {}),
              ...(error.recoveryPath ? { recoveryPath: error.recoveryPath } : {})
            });
          }
        }
        const restored = new Set(moved.map(entry => entry.fromName));
        record.moved = record.moved.filter(entry => !restored.has(entry.toName));
        record.pending = record.pending.filter(entry => !restored.has(entry.toName)).concat(pending);
        const uniqueTargets = [...targetMap.values()];
        const primaryTarget = uniqueTargets[0] || from;
        return {
          operation,
          canUndo: record.moved.length > 0,
          ...describe(to, primaryTarget, moved, skipped, record.pending, {
            tos: uniqueTargets.map(publicDirectory)
          })
        };
      } catch (error) {
        return problem(error);
      }
    });
  }

  async function retryFavorites(client, operation) {
    return exclusive(async () => {
      const record = clientState(client).operations.get(operation);
      if (!record) return problem(fail('EXPIRED'));
      const pending = [];
      for (const entry of record.pending) {
        try { await syncFavorites(entry); } catch { pending.push(entry); }
      }
      record.pending = pending;
      return { favoritesPending: pending.length };
    });
  }

  return { begin, preview, commit, transferPaths, undo, retryFavorites };
}

module.exports = { createImageMoveService, isCosMoveDirectory, isImageMoveStagingName };
