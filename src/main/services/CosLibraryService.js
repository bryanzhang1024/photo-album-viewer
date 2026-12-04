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
    this.configError = null;
    this.rootCatalogs = new Map();
    this.summary = { ...EMPTY_SUMMARY };
    this.lastIndexedAt = null;
    this.cached = false;
    this.initialized = false;
    this.listeners = new Set();
    this.revision = 0;
    this.imageSnapshotRevision = 0;
    this.configChain = Promise.resolve();
    this.registerApprovedRoot = options.registerApprovedRoot;
    this.unregisterApprovedRoot = options.unregisterApprovedRoot;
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

  readRootConfig() {
    // Startup path authorization and lazy catalog initialization share one read.
    this.startupRootConfig ??= this.loadRootConfig();
    return this.startupRootConfig;
  }

  async loadRootConfig() {
    let raw;
    try {
      raw = await this.fs.readFile(this.configPath, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      throw error;
    }
    const config = JSON.parse(raw);
    // Legacy configurations omit the version, label and kind.
    if (!Array.isArray(config?.roots) || (Object.hasOwn(config, 'version') && config.version !== 1)) {
      throw new TypeError('Cos 图库位置配置格式无效');
    }
    const ids = new Set();
    return config.roots.map((root) => {
      if (!root || typeof root.id !== 'string' || !root.id.trim() || ids.has(root.id)
        || typeof root.path !== 'string' || !path.isAbsolute(root.path) || root.path.includes('\0')
        || (Object.hasOwn(root, 'label') && typeof root.label !== 'string')
        || (Object.hasOwn(root, 'kind') && !['sets', 'collections'].includes(root.kind))) {
        throw new TypeError('Cos 图库位置配置包含无效或重复的位置');
      }
      ids.add(root.id);
      return {
        id: root.id,
        path: path.resolve(root.path),
        label: root.label || path.basename(root.path),
        kind: root.kind || (path.basename(root.path).startsWith('400') ? 'collections' : 'sets')
      };
    });
  }

  assertRootConfigAvailable() {
    if (this.configError) throw new Error(this.configError);
  }

  async initializeOnce() {
    await this.people?.initialize();
    if (this.people) this.catalog.setPersonData(this.people.getData());
    try {
      this.roots = await this.readRootConfig();
    } catch {
      this.configError = '无法读取 Cos 图库位置配置，原文件已保留。恢复配置后请重新打开应用。';
      this.initialized = true;
      return this.getStatus();
    } finally {
      this.startupRootConfig = null;
    }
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
        this.cached = this.rootCatalogs.size > 0;
      } catch (error) {
        this.rootCatalogs.clear();
        this.catalog.reset();
      }
    }
    this.initialized = true;
    if (this.roots.some(root => root.status === 'online')) {
      this.backgroundRefresh = this.refresh().catch(() => {}).finally(() => {
        this.backgroundRefresh = null;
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
      root.readError = null;
      try {
        const stats = await this.fs.stat(root.path);
        root.status = stats.isDirectory() ? 'online' : 'offline';
      } catch (error) {
        root.status = 'offline';
        if (error.code === 'EACCES' || error.code === 'EPERM') {
          root.readError = this.catalog.makeError(root.id, '', error);
        }
      }
    }));
  }

  async addRoot(rootPath, options = {}) {
    return this.enqueueConfigOp(async () => {
      if (!this.initialized || this.initializing) await this.initialize();
      this.assertRootConfigAvailable();
      const normalizedPath = path.resolve(rootPath || '');
      if (!path.isAbsolute(rootPath || '')) throw new TypeError('Cos library root must be absolute');
      const stats = await this.fs.stat(normalizedPath);
      if (!stats.isDirectory()) throw new TypeError('Cos library root must be a directory');

      const existing = this.roots.find(root => root.path === normalizedPath);
      const id = existing?.id || rootIdForPath(normalizedPath);
      const owner = `cos:${id}`;
      if (this.registerApprovedRoot && !await this.registerApprovedRoot(normalizedPath, { owner, directoryOnly: true })) {
        throw new Error('无法授权访问所选 Cos 图库目录');
      }
      if (!existing) {
        const roots = [...this.roots, {
          id, path: normalizedPath, label: path.basename(normalizedPath), status: 'online',
          kind: path.basename(normalizedPath).startsWith('400') ? 'collections' : 'sets'
        }];
        try {
          await this.saveConfig(roots);
        } catch (error) {
          await this.unregisterApprovedRoot?.(normalizedPath, { owner });
          throw error;
        }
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
      if (!this.initialized || this.initializing) await this.initialize();
      this.assertRootConfigAvailable();
      const removed = this.roots.find(root => root.id === rootId);
      if (!removed) return this.getStatus();
      const roots = this.roots.filter((root) => root.id !== rootId);
      await this.saveConfig(roots);
      await this.unregisterApprovedRoot?.(removed.path, { owner: `cos:${rootId}` });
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
        const status = this.getStatus();
        this.publish('status', status);
        return status;
      }
      await this.refresh();
      return this.getStatus();
    });
  }

  async refresh(options = {}) {
    this.assertRootConfigAvailable();
    if (this.refreshing) return this.refreshing;
    this.refreshDeletes = new Set();
    this.refreshing = this.refreshOnce(options);
    this.refreshError = null;
    this.publish('status', this.getStatus());
    try {
      return await this.refreshing;
    } catch (error) {
      this.refreshError = error?.message || '无法更新 Cos 索引';
      throw error;
    } finally {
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
      if (root.status !== 'online') {
        if (root.readError) failures.push(root.readError);
        continue;
      }
      const next = new CosCatalogService({ fs: this.fs });
      await next.buildIndex([root], { ...options, onProgress: progress => {
        if (progress.processed === 1 || progress.processed === progress.total || progress.processed % 50 === 0) {
          options.onProgress?.(progress);
          this.publish('progress', progress);
        }
      } });
      const errors = next.getErrors();
      const rootLevelFailure = errors.find((item) => !item.relativePath);
      if (rootLevelFailure) {
        // A failed enumeration is not an empty index; keep the last known snapshot, if any.
        root.readError = rootLevelFailure;
        failures.push(rootLevelFailure);
        continue;
      }
      if (errors.length && this.rootCatalogs.has(root.id)) {
        failures.push(...errors);
        // 仅个别子目录损坏：保留受损子目录的旧记录，其余健康套图正常更新。
        const failedRelPaths = new Set(errors.map((item) => item.relativePath).filter(Boolean));
        const previousSnapshot = this.rootCatalogs.get(root.id);
        const mergedSnapshot = next.exportSnapshot();
        // Retain failed *locations*, not all locations of a logical set with one failed copy.
        const previous = new CosCatalogService({ fs: this.fs });
        previous.importSnapshot(previousSnapshot, [root]);
        for (const record of previous.sets.values()) {
          const failed = record.locations.filter(location => failedRelPaths.has(location.relativePath));
          if (failed.length) mergedSnapshot.sets.push(previous.exportSet(record, failed));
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
    if (refreshed) this.lastIndexedAt = this.now();
    this.cached = this.rootCatalogs.size > 0;
    let revision;
    do {
      revision = this.revision;
      await this.saveCache();
    } while (revision !== this.revision);
    const partial = failures.length > 0 || this.roots.some(root => root.status !== 'online');
    return {
      ...this.getStatus({ refreshing: false }),
      ok: !partial,
      code: failures.length ? 'INDEX_READ_FAILED' : partial ? 'OFFLINE_ROOTS' : undefined,
      refreshedRoots: refreshed
    };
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

  getStatus({ refreshing = Boolean(this.refreshing), includeRootPaths = false } = {}) {
    const rootReadErrors = this.roots.flatMap(root => root.readError ? [root.readError] : []);
    let state = 'ready';
    if (this.roots.length === 0) state = 'empty';
    else if (rootReadErrors.length || this.roots.some((root) => root.status !== 'online')) state = 'partial';
    if (!this.cached && refreshing) state = 'indexing';
    if (this.configError) state = 'error';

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
      roots: this.roots.map(({ id, status, kind, path }, index) => ({ id, label: displayLabels[index], status, kind, ...(includeRootPaths ? { path } : {}) })),
      summary: { ...this.summary, errorCount: this.summary.errorCount + rootReadErrors.length },
      lastIndexedAt: this.lastIndexedAt,
      cached: this.cached,
      refreshing,
      configError: this.configError,
      refreshError: this.refreshError || null,
      intakeError: this.intakeError || null,
      revision: this.revision,
      facets: this.catalog.getFacets(),
      errors: [...this.catalog.getErrors(), ...rootReadErrors]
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
      metadataError: data?.metadataError || null, releaseId: data?.releaseId || null, fileHashes: data?.fileHashes || [], readAt: data?.readAt || null };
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

  getSet(setId, { locationId } = {}) {
    return this.withFavoriteTargets(this.catalog.getSet(setId, locationId));
  }

  findSetIdByAlbumPath(absolutePath) {
    return typeof absolutePath === 'string' ? this.catalog.setIdsByAlbumPath.get(path.resolve(absolutePath)) : undefined;
  }

  // Runtime-only paths connect Cos cards to ordinary album favorites. Keep the
  // catalog snapshot portable and avoid filesystem queries for every card.
  withFavoriteTargets(item) {
    if (!item) return null;
    const locations = this.catalog.sets.get(item.id)?.locations || [];
    const selected = this.catalog.getLocation(item.id, item.locationId);
    const ordered = selected ? [selected, ...locations.filter(location => location !== selected)] : locations;
    const favoriteTargets = ordered.map(location => ({
      path: location.albumPath,
      online: location.status === 'online',
      previewImagePath: location.media[0]?.absolutePath || null
    }));
    return { ...item, favoriteTargets };
  }

  listSetMedia(setId, options) {
    return this.catalog.listSetMedia(setId, options);
  }

  resolveMediaPath(mediaId) {
    return this.catalog.resolveMediaPath(mediaId);
  }

  async findSetAlbumLocation(setId, { locationId, refreshIfMissing = true, preferNonempty = false } = {}) {
    const indexed = () => {
      const bound = this.catalog.getLocation(setId, locationId);
      const preferred = this.catalog.getLocation(setId);
      if (preferNonempty && bound?.media.length === 0 && preferred?.media.length) return preferred;
      return bound || preferred;
    };
    const validate = async (location) => {
      if (location?.status !== 'online') return null;
      try {
        const metadata = JSON.parse(await this.fs.readFile(path.join(location.albumPath, 'cosset.json'), 'utf8'));
        return metadata.schema === 'cosset/1' && metadata.id?.trim() === setId ? location : null;
      } catch { return null; }
    };

    const catalog = this.catalog;
    const current = await validate(indexed());
    // A parallel open/Finder request may already have rebuilt the index while we read.
    if (catalog !== this.catalog) return this.findSetAlbumLocation(setId, { locationId, refreshIfMissing: false, preferNonempty });
    if (current || !refreshIfMissing || this.configError || !this.roots.length) return current;
    // Regular opens, explicit album refreshes and Finder share one in-flight reindex.
    await (this.refreshing || this.refresh());
    const refreshed = await validate(indexed());
    return refreshed || validate(this.catalog.getLocation(setId));
  }

  async resolveSetAlbumPath(setId, options = {}) {
    return (await this.findSetAlbumLocation(setId, options))?.albumPath || null;
  }

  async getSetImagesPage(setId, options = {}) {
    const { locationId, forceRefresh, refreshIfMissing = true } = options;
    if (forceRefresh && this.refreshing) await this.refreshing.catch(() => {});
    const firstPage = !options.offset;
    // Once bound, pagination uses that exact snapshot without probing or scanning the library.
    let location = firstPage || forceRefresh
      ? await this.findSetAlbumLocation(setId, { locationId, refreshIfMissing, preferNonempty: !forceRefresh })
      : this.catalog.getLocation(setId, locationId);
    const record = this.catalog.sets.get(setId);
    if (location?.status !== 'online' || !record) {
      return { success: false, images: [], totalCount: 0, error: '套图所在目录不可用' };
    }
    if (this.catalog.getLocation(setId, location.locationId) !== location) {
      return this.getSetImagesPage(setId, options);
    }
    if (forceRefresh) {
      let media;
      const before = location.media;
      try {
        media = await this.catalog.readSetMedia(location.albumPath, location.rootId, location.relativePath);
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
          // The directory may have been renamed between validation and enumeration.
          const reconnected = await this.findSetAlbumLocation(setId, { locationId: location.locationId });
          if (reconnected && reconnected.albumPath !== location.albumPath) return this.getSetImagesPage(setId, options);
        }
        return { success: false, images: [], totalCount: 0, error: error.message };
      }
      if (this.catalog.sets.get(setId) !== record || this.refreshing || before !== location.media) {
        return this.getSetImagesPage(setId, options);
      }
      this.catalog.replaceLocationMedia(record, location, media);
      const snapshot = this.rootCatalogs.get(location.rootId);
      if (snapshot) {
        const copies = record.locations.filter(copy => copy.rootId === location.rootId);
        snapshot.sets = snapshot.sets.filter(item => item.id !== setId);
        snapshot.sets.push(this.catalog.exportSet(record, copies));
      }
      this.summary = { ...EMPTY_SUMMARY, ...this.catalog.getSummary() };
      this.revision += 1;
      this.publish('set', { setId, locationId: location.locationId, revision: this.revision });
      // Keep the current nonempty copy; if it was emptied, use another nonempty online copy.
      const preferred = this.catalog.getLocation(setId);
      if (!location.media.length && preferred !== location) {
        const rebound = await this.findSetAlbumLocation(setId, { locationId: preferred.locationId });
        if (rebound?.media.length) location = rebound;
      }
    }
    const freshOpen = firstPage && !locationId && refreshIfMissing;
    if (!location.imageMetadata || (freshOpen && !location.readingImageMetadata)) {
      location.readingImageMetadata = true;
      const reading = Promise.all(location.media.map(async item => {
        try {
          const stats = await this.fs.stat(item.absolutePath);
          return { path: item.absolutePath, name: item.name, size: stats.size, lastModified: stats.mtime, mtimeMs: stats.mtimeMs };
        } catch {
          return { path: item.absolutePath, name: item.name, size: 0, lastModified: null, unavailable: true };
        }
      }));
      location.imageMetadata = reading;
      location.imageSnapshotRevision = ++this.imageSnapshotRevision;
      reading.then(() => {
        if (location.imageMetadata === reading) location.readingImageMetadata = false;
      });
    }
    const pendingMetadata = location.imageMetadata;
    // This token follows the actual metadata used for slicing, not unrelated library changes.
    const snapshotRev = location.imageSnapshotRevision;
    const metadata = await pendingMetadata;
    const page = await FileSystemService.getAlbumImagesPage(location.albumPath, options, metadata);
    if (location.imageMetadata !== pendingMetadata || this.catalog.sets.get(setId) !== record) {
      return this.getSetImagesPage(setId, { ...options, forceRefresh: false });
    }
    return { ...page, snapshotRev, locationId: location.locationId, ...(firstPage && { set: this.getSet(setId, { locationId: location.locationId }) }) };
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
          const location = record.locations?.find(loc => loc.rootId === root.id && loc.relativePath === directory);
          if (!location) continue;
          if (Array.isArray(location.mediaPaths)) {
            const remaining = location.mediaPaths.filter(entry => entry !== relative);
            if (remaining.length === location.mediaPaths.length) continue;
            location.mediaPaths = remaining;
            location.imageCount = remaining.length;
            location.coverMediaId = null;
            location.empty = !remaining.length;
          } else {
            const { media } = record;
            const entries = Array.isArray(media) ? media : (media?.paths || media?.names);
            if (!Array.isArray(entries)) continue;
            const remaining = entries.filter(entry => Array.isArray(media)
              ? entry.rootId !== root.id || entry.relativePath !== relative
              : (media.paths ? entry : path.join(media.directory, entry)) !== relative);
            if (remaining.length === entries.length) continue;
            record.media = Array.isArray(media) ? remaining : {
              ...media, [media.paths ? 'paths' : 'names']: remaining
            };
            record.imageCount = location.imageCount = remaining.length;
            record.coverMediaId = location.coverMediaId = null;
            location.empty = !remaining.length;
          }
          changed = true;
        }
      }
    }
    return changed;
  }

  invalidateMediaPath(absolutePath) {
    if (!absolutePath) return false;
    const target = path.resolve(absolutePath);
    this.refreshDeletes?.add(target);
    const snapshotChanged = this.pruneDeletedMedia([target]);
    const affected = [];
    let directory = path.dirname(target);
    // Collections can store images several levels below their album directory.
    while (directory !== path.dirname(directory)) {
      const setId = this.findSetIdByAlbumPath(directory);
      const record = this.catalog.sets.get(setId);
      for (const location of record?.locations || []) {
        if (location.albumPath !== directory) continue;
        const remaining = location.media.filter(item => item.absolutePath !== target);
        if (remaining.length === location.media.length) continue;
        this.catalog.replaceLocationMedia(record, location, remaining);
        affected.push({ setId, locationId: location.locationId });
      }
      directory = path.dirname(directory);
    }
    if (affected.length) this.summary = { ...EMPTY_SUMMARY, ...this.catalog.getSummary() };
    if (affected.length || snapshotChanged) this.revision += 1;
    for (const update of affected) this.publish('set', { ...update, revision: this.revision });
    return affected.length > 0;
  }

}

module.exports = {
  CosLibraryService,
  EMPTY_SUMMARY,
  rootIdForPath
};
