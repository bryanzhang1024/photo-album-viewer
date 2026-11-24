const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { readFirstIntake } = require('../../common/cosFirstIntake');
const FileSystemService = require('./FileSystemService');
const { CosCatalogService } = require('./CosCatalogService');

const EMPTY_SUMMARY = Object.freeze({
  setCount: 0,
  characterCount: 0,
  coserCount: 0,
  coserCategoryCount: 0,
  lookCount: 0,
  imageCount: 0,
  errorCount: 0
});

async function readJson(fsApi, filePath) {
  try {
    return JSON.parse(await fsApi.readFile(filePath, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * 只判断文件是否存在。
 *
 * 不要用 readJson 来做存在性检查：`.pre-3.4.json` 副本实测 30MB，
 * 为了「它在不在」而读进来再 JSON.parse 一遍是纯浪费。
 */
async function fileExists(fsApi, filePath) {
  if (typeof fsApi.access === 'function') {
    try {
      await fsApi.access(filePath, fs.constants.F_OK);
      return true;
    } catch (error) {
      return false;
    }
  }

  try {
    await fsApi.stat(filePath);
    return true;
  } catch (error) {
    return false;
  }
}

let atomicWriteSeq = 0;

async function writeJsonAtomic(fsApi, filePath, value, { pretty = true } = {}) {
  await fsApi.mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.${++atomicWriteSeq}.tmp`;
  await fsApi.writeFile(temporaryPath, JSON.stringify(value, null, pretty ? 2 : 0), 'utf8');
  await fsApi.rename(temporaryPath, filePath);
}

function rootIdForPath(rootPath) {
  return `root:${crypto.createHash('sha1').update(rootPath).digest('hex')}`;
}

class CosLibraryService {
  constructor(options = {}) {
    if (!options.configPath || !options.cachePath) {
      throw new TypeError('CosLibraryService requires configPath and cachePath');
    }
    this.people = options.personPreferences || null;
    this.configPath = options.configPath;
    this.cachePath = options.cachePath;
    this.intakePath = options.intakePath;
    this.intakeDates = new Map();
    this.fs = options.fs || fs.promises;
    this.now = options.now || Date.now;
    this.catalog = options.catalog || new CosCatalogService({ fs: this.fs });
    this.roots = [];
    this.rootCatalogs = new Map();
    this.summary = { ...EMPTY_SUMMARY };
    this.lastIndexedAt = null;
    this.cached = false;
    this.initialized = false;
    this.listeners = new Set();
    this.revision = 0;
    this.configChain = Promise.resolve();
  }

  enqueueConfigOp(task) {
    const next = this.configChain.then(task, task);
    this.configChain = next.catch(() => {});
    return next;
  }

  async initialize() {
    if (this.initializing) return this.initializing;
    if (this.initialized) return this.getStatus();
    this.initializing = this.initializeOnce();
    try { return await this.initializing; } finally { this.initializing = null; }
  }

  async reloadIntake(fallback) {
    if (!this.intakePath) return;
    try {
      const ledger = await readJson(this.fs, this.intakePath);
      if (!ledger) throw new Error('找不到首次入库清单');
      this.intakeDates = readFirstIntake(ledger);
      this.intakeLedger = ledger;
      this.intakeError = null;
    } catch (error) {
      if (!this.intakeLedger && fallback) {
        try {
          this.intakeDates = readFirstIntake(fallback);
          this.intakeLedger = fallback;
        } catch {
          // A damaged cache cannot supply reliable dates.
        }
      }
      this.intakeError = this.intakeLedger
        ? '首次入库清单未更新，正在使用上次成功读取的记录'
        : '首次入库清单不可用';
      console.warn('[Cos]', this.intakeError, error.message);
    }
    this.catalog.firstIntakeDates = this.intakeDates;
    this.catalog.clearSetListCache();
  }

  async initializeOnce() {
    await this.people?.initialize();
    if (this.people) this.catalog.setPersonData(this.people.getData());
    const config = await readJson(this.fs, this.configPath).catch(() => null);
    this.roots = Array.isArray(config?.roots)
      ? config.roots
        .filter((root) => root && typeof root.id === 'string' && typeof root.path === 'string')
        .map((root) => ({ id: root.id, path: path.resolve(root.path), label: root.label || path.basename(root.path),
          kind: root.kind || (path.basename(root.path).startsWith('400') ? 'collections' : 'sets') }))
      : [];
    await this.updateRootStatuses();

    const cache = await readJson(this.fs, this.cachePath).catch(() => null);
    this.people?.importFallback(cache?.personMetadata);
    await this.reloadIntake(cache?.firstIntake);
    if (cache && [1, 2].includes(cache.version)) {
      try {
        if (cache.rootCatalogs) {
          this.rootCatalogs = new Map(Object.entries(cache.rootCatalogs));
        } else if (cache.catalog) {
          // Migrate old shared snapshots without assuming another location has the same files.
          for (const root of this.roots) {
            const sets = cache.catalog.sets.filter(r => r.locations.some(l => l.rootId === root.id)).map(r => ({
              ...r, locations: r.locations.filter(l => l.rootId === root.id),
              media: Array.isArray(r.media) ? r.media.filter(m => m.rootId === root.id)
                : r.media?.rootId === root.id ? r.media : null
            }));
            this.rootCatalogs.set(root.id, { ...cache.catalog, sets });
          }
          if (!await fileExists(this.fs, `${this.cachePath}.pre-3.4.json`)) {
            await writeJsonAtomic(this.fs, `${this.cachePath}.pre-3.4.json`, cache, { pretty: false });
          }
        }
        this.rebuildCatalog();
        this.lastIndexedAt = cache.createdAt || null;
        this.cached = true;
      } catch (error) {
        this.rootCatalogs.clear();
        this.catalog.reset();
      }
    }
    this.initialized = true;
    if (this.roots.some(root => root.status === 'online')) {
      this.backgroundRefresh = this.refresh().catch(error => {
        this.refreshError = error?.message || '无法更新 Cos 索引';
      }).finally(() => {
        this.backgroundRefresh = null;
        this.publish('status', this.getStatus());
      });
    }
    return this.getStatus();
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  publish(type, payload) {
    for (const listener of this.listeners) listener({ type, payload });
  }

  async updateRootStatuses() {
    await Promise.all(this.roots.map(async (root) => {
      try {
        const stats = await this.fs.stat(root.path);
        root.status = stats.isDirectory() ? 'online' : 'offline';
      } catch (error) {
        root.status = 'offline';
      }
    }));
  }

  async addRoot(rootPath, options = {}) {
    return this.enqueueConfigOp(async () => {
      const normalizedPath = path.resolve(rootPath || '');
      if (!path.isAbsolute(rootPath || '')) throw new TypeError('Cos library root must be absolute');
      const stats = await this.fs.stat(normalizedPath);
      if (!stats.isDirectory()) throw new TypeError('Cos library root must be a directory');

      const id = rootIdForPath(normalizedPath);
      if (!this.roots.some((root) => root.id === id)) {
        const roots = [...this.roots, {
          id, path: normalizedPath, label: path.basename(normalizedPath), status: 'online',
          kind: path.basename(normalizedPath).startsWith('400') ? 'collections' : 'sets'
        }];
        await this.saveConfig(roots);
        // A refresh may have started while the new config was being written.
        while (this.refreshing) await this.refreshing.catch(() => {});
        this.roots = roots;
      }
      await this.refresh(options);
      return this.getStatus();
    });
  }

  async removeRoot(rootId) {
    return this.enqueueConfigOp(async () => {
      const roots = this.roots.filter((root) => root.id !== rootId);
      await this.saveConfig(roots);
      while (this.refreshing) await this.refreshing.catch(() => {});
      this.roots = roots;
      this.rootCatalogs.delete(rootId);
      this.rebuildCatalog();
      if (this.roots.length === 0) {
        this.catalog.reset();
        this.summary = { ...EMPTY_SUMMARY };
        this.lastIndexedAt = null;
        this.cached = false;
        await this.saveCache();
        return this.getStatus();
      }
      await this.refresh();
      return this.getStatus();
    });
  }

  async refresh(options = {}) {
    if (this.refreshing) return this.refreshing;
    this.refreshDeletes = new Set();
    this.refreshing = this.refreshOnce(options);
    this.refreshError = null;
    this.publish('status', this.getStatus());
    try { return await this.refreshing; } finally {
      this.refreshing = null;
      this.refreshDeletes = null;
      this.publish('status', this.getStatus());
    }
  }

  async refreshOnce(options = {}) {
    await this.people?.reloadMetadata();
    await this.reloadIntake();
    await this.updateRootStatuses();
    let refreshed = 0;
    const failures = [];
    for (const root of this.roots) {
      if (root.status !== 'online') continue;
      const next = new CosCatalogService({ fs: this.fs });
      await next.buildIndex([root], { ...options, onProgress: progress => {
        if (progress.processed === 1 || progress.processed === progress.total || progress.processed % 50 === 0) {
          options.onProgress?.(progress);
          this.publish('progress', progress);
        }
      } });
      const errors = next.getErrors();
      const rootLevelFailure = errors.some((item) => !item.relativePath);
      if (errors.length && this.rootCatalogs.has(root.id)) {
        failures.push(...errors);
        root.refreshError = true;
        if (rootLevelFailure) {
          // 根目录本身不可读：保留整根旧快照，避免误删。
          continue;
        }
        // 仅个别子目录损坏：保留受损子目录的旧记录，其余健康套图正常更新。
        const failedRelPaths = new Set(errors.map((item) => item.relativePath).filter(Boolean));
        const previousSnapshot = this.rootCatalogs.get(root.id);
        const mergedSnapshot = next.exportSnapshot();
        const freshIds = new Set(mergedSnapshot.sets.map((s) => s.id));
        for (const oldSet of (previousSnapshot?.sets || [])) {
          const belongsToFailed = (oldSet.locations || []).some((loc) => failedRelPaths.has(loc.relativePath));
          if (belongsToFailed && !freshIds.has(oldSet.id)) {
            mergedSnapshot.sets.push(oldSet);
            freshIds.add(oldSet.id);
          }
        }
        this.rootCatalogs.set(root.id, mergedSnapshot);
        refreshed += 1;
        continue;
      }
      this.rootCatalogs.set(root.id, next.exportSnapshot());
      refreshed += 1;
    }
    this.pruneDeletedMedia(this.refreshDeletes || []);
    this.rebuildCatalog();
    this.catalog.errors.push(...failures);
    this.summary = { ...EMPTY_SUMMARY, ...this.catalog.getSummary() };
    if (refreshed) this.lastIndexedAt = this.now();
    this.cached = this.rootCatalogs.size > 0;
    let revision;
    do {
      revision = this.revision;
      await this.saveCache();
    } while (revision !== this.revision);
    const partial = failures.length > 0 || this.roots.some(root => root.status !== 'online');
    return { ...this.getStatus(), ok: !partial, code: failures.length ? 'INDEX_READ_FAILED' : partial ? 'OFFLINE_ROOTS' : undefined, refreshedRoots: refreshed };
  }

  rebuildCatalog() {
    const next = new CosCatalogService({ fs: this.fs });
    // Prefer online locations; keep each root's independent media snapshot on disk.
    const ordered = [...this.roots].sort((a,b) => Number(b.status === 'online') - Number(a.status === 'online'));
    for (const root of ordered) {
      const snapshot = this.rootCatalogs.get(root.id);
      if (!snapshot) continue;
      const part = new CosCatalogService({ fs: this.fs });
      part.importSnapshot(snapshot, this.roots);
      for (const record of part.sets.values()) next.ingestRecord(record);
      next.errors.push(...part.getErrors());
    }
    if (this.people) next.setPersonData(this.people.getData());
    next.firstIntakeDates = this.intakeDates;
    this.catalog = next;
    this.summary = { ...EMPTY_SUMMARY, ...next.getSummary() };
    this.revision += 1;
  }

  async saveConfig(roots) {
    await writeJsonAtomic(this.fs, this.configPath, {
      version: 1,
      roots: roots.map(({ id, path: rootPath, label, kind }) => ({ id, path: rootPath, label, kind }))
    });
  }

  async saveCache() {
    await writeJsonAtomic(this.fs, this.cachePath, {
      version: 2,
      ...(this.intakeLedger ? { firstIntake: this.intakeLedger } : {}),
      ...(this.people ? { personMetadata: this.people.metadata } : {}),
      rootCatalogs: Object.fromEntries(this.rootCatalogs),
      createdAt: this.lastIndexedAt,
      summary: this.summary
    }, { pretty: false });
  }

  getStatus() {
    let state = 'ready';
    if (this.roots.length === 0) state = 'empty';
    else if (this.roots.some((root) => root.status !== 'online')) state = 'partial';
    if (!this.cached && this.refreshing) state = 'indexing';

    const labelCounts = new Map();
    for (const root of this.roots) {
      labelCounts.set(root.label, (labelCounts.get(root.label) || 0) + 1);
    }
    const candidateLabels = this.roots.map((root) => (
      labelCounts.get(root.label) > 1
        ? `${root.label} · ${path.basename(path.dirname(root.path))}`
        : root.label
    ));
    const candidateCounts = new Map();
    for (const label of candidateLabels) {
      candidateCounts.set(label, (candidateCounts.get(label) || 0) + 1);
    }
    const candidateIndexes = new Map();
    const displayLabels = candidateLabels.map((label) => {
      if (candidateCounts.get(label) === 1) return label;
      const index = (candidateIndexes.get(label) || 0) + 1;
      candidateIndexes.set(label, index);
      return `${label} #${index}`;
    });

    return {
      state,
      roots: this.roots.map(({ id, status, kind }, index) => ({ id, label: displayLabels[index], status, kind })),
      summary: { ...this.summary },
      lastIndexedAt: this.lastIndexedAt,
      cached: this.cached,
      refreshing: Boolean(this.refreshing),
      refreshError: this.refreshError || null,
      intakeError: this.intakeError || null,
      revision: this.revision,
      facets: this.catalog.getFacets(),
      errors: this.catalog.getErrors()
    };
  }

  getPersonState() {
    const data = this.people?.getData();
    const personIds = {};
    const groups = this.catalog.personGroups();
    const aliases = new Map();
    for (const group of groups.values()) {
      for (const alias of [group.name, ...group.aliases]) {
        const legacy = `coser:${alias}`;
        if (!aliases.has(legacy)) aliases.set(legacy, new Set());
        aliases.get(legacy).add(group.id);
      }
    }
    for (const [legacy, ids] of aliases) if (!groups.has(legacy) && ids.size === 1) personIds[legacy] = [...ids][0];
    return { personIds, likedIds: data?.likedIds || [], error: data?.error || null, revision: data?.revision || null,
      releaseId: data?.releaseId || null, fileHashes: data?.fileHashes || [], readAt: data?.readAt || null };
  }

  async setPersonLiked(id, liked) {
    id = this.getPersonState().personIds[id] || id;
    if (!this.people || !this.catalog.personGroups().has(id)) throw new Error('找不到可标记的人物');
    await this.people.setLiked(id, liked);
    this.catalog.setPersonData(this.people.getData());
    this.revision += 1;
    const state = this.getPersonState();
    this.publish('people', state);
    return state;
  }

  listCharacters(options) {
    return this.catalog.listCharacters(options);
  }

  listLooks(options) {
    return this.catalog.listLooks(options);
  }

  listCosers(options) {
    return this.catalog.listCosers(options);
  }

  listSets(options) {
    const result = this.catalog.listSets(options);
    return { ...result, items: result.items.map(item => this.withFavoriteTargets(item)) };
  }

  listSetIds(options) {
    return this.catalog.listSetIds(options);
  }

  listRandomSetIds(options) {
    return this.catalog.listRandomSetIds(options);
  }

  getSet(setId) {
    return this.withFavoriteTargets(this.catalog.getSet(setId));
  }

  // Runtime-only paths connect Cos cards to ordinary album favorites. Keep the
  // catalog snapshot portable and avoid filesystem queries for every card.
  withFavoriteTargets(item) {
    if (!item) return null;
    const record = this.catalog.sets.get(item.id);
    const favoriteTargets = item.locations.flatMap(location => {
      const root = this.roots.find(candidate => candidate.id === location.rootId);
      if (!root) return [];
      const albumPath = path.resolve(root.path, location.relativePath);
      if (!albumPath.startsWith(`${root.path}${path.sep}`)) return [];
      const online = root.status === 'online' && location.status === 'online';
      const preview = online ? record?.media.find(media => media.rootId === root.id)?.absolutePath : null;
      return [{ path: albumPath, online, previewImagePath: preview || null }];
    });
    return { ...item, favoriteTargets };
  }

  listSetMedia(setId, options) {
    return this.catalog.listSetMedia(setId, options);
  }

  resolveMediaPath(mediaId) {
    return this.catalog.resolveMediaPath(mediaId);
  }

  async resolveSetAlbumPath(setId, { refreshIfMissing = true } = {}) {
    const find = async () => {
      const record = this.catalog.getSet(setId);
      if (!record) return null;
      for (const location of record.locations) {
        const root = this.roots.find(r => r.id === location.rootId && r.status === 'online');
        if (!root) continue;
        const resolved = path.resolve(root.path, location.relativePath);
        if (!resolved.startsWith(`${root.path}${path.sep}`)) continue;
        try {
          const metadata = JSON.parse(await this.fs.readFile(path.join(resolved, 'cosset.json'), 'utf8'));
          if (metadata.id === setId) return resolved;
        } catch { /* stale path: retry after rebuilding current locations */ }
      }
      return null;
    };
    const current = await find();
    if (current || !refreshIfMissing) return current;
    await this.refresh();
    return find();
  }

  async getSetImagesPage(setId, options = {}) {
    if (options.forceRefresh) await this.refresh();
    const albumPath = await this.resolveSetAlbumPath(setId, { refreshIfMissing: false });
    const record = this.catalog.sets.get(setId);
    if (!albumPath || !record) return { success: false, images: [], totalCount: 0, error: '收藏所在目录不可用' };
    if (!record.imageMetadata || options.forceRefresh) {
      record.imageMetadata = Promise.all(record.media.map(async item => {
        try {
          const stats = await this.fs.stat(item.absolutePath);
          return { path: item.absolutePath, name: item.name, size: stats.size, lastModified: stats.mtime };
        } catch {
          return { path: item.absolutePath, name: item.name, size: 0, lastModified: null, unavailable: true };
        }
      }));
    }
    const pendingMetadata = record.imageMetadata;
    const metadata = await pendingMetadata;
    if (record.imageMetadata !== pendingMetadata || this.catalog.sets.get(setId) !== record) {
      return this.getSetImagesPage(setId, { ...options, forceRefresh: false });
    }
    return FileSystemService.getAlbumImagesPage(albumPath, options, metadata);
  }

  pruneDeletedMedia(deletedPaths) {
    let changed = false;
    for (const target of deletedPaths) {
      for (const root of this.roots) {
        const relative = path.relative(root.path, target);
        if (!relative || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
        const directory = relative.split(path.sep)[0];
        const snapshot = this.rootCatalogs.get(root.id);
        for (const record of snapshot?.sets || []) {
          if (!record.locations?.some((loc) => loc.rootId === root.id && loc.relativePath === directory)) continue;
          const { media } = record;
          if (!media) continue;
          const entries = Array.isArray(media) ? media : (media.paths || media.names);
          if (!Array.isArray(entries)) continue;
          const remaining = entries.filter((entry) => {
            if (Array.isArray(media)) return entry.rootId !== root.id || entry.relativePath !== relative;
            return (media.paths ? entry : path.join(media.directory, entry)) !== relative;
          });
          if (remaining.length === entries.length) continue;
          record.media = Array.isArray(media) ? remaining : {
            ...media, [media.paths ? 'paths' : 'names']: remaining
          };
          record.imageCount = remaining.length;
          record.coverMediaId = null;
          changed = true;
        }
      }
    }
    return changed;
  }

  invalidateMediaPath(absolutePath) {
    if (!absolutePath || !this.catalog?.sets) return false;
    const target = path.resolve(absolutePath);
    this.refreshDeletes?.add(target);
    const snapshotChanged = this.pruneDeletedMedia([target]);
    let invalidated = false;
    for (const record of this.catalog.sets.values()) {
      if (!Array.isArray(record.media) || record.media.length === 0) continue;
      const before = record.media.length;
      const remaining = record.media.filter((item) => {
        if (!item?.absolutePath) return true;
        const match = path.resolve(item.absolutePath) === target;
        if (match && this.catalog.mediaPaths) this.catalog.mediaPaths.delete(item.id);
        return !match;
      });
      if (remaining.length !== before) {
        record.media = remaining;
        record.imageCount = remaining.length;
        record.coverMediaId = remaining[0]?.id || null;
        record.imageMetadata = null;
        invalidated = true;
      }
    }
    if (invalidated) {
      this.catalog.clearSetListCache();
      this.summary = { ...EMPTY_SUMMARY, ...this.catalog.getSummary() };
    }
    if (invalidated || snapshotChanged) this.revision += 1;
    return invalidated;
  }

}

module.exports = {
  CosLibraryService,
  EMPTY_SUMMARY,
  rootIdForPath
};
