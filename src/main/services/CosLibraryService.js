const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { readFirstIntake } = require('../../common/cosFirstIntake');
const FileSystemService = require('./FileSystemService');
const { CosCatalogService, makeLocationId } = require('./CosCatalogService');
const { extractReleaseNo, parseExclusionJson } = require('./CosExclusionService');
const { characterNameFromId } = require('./CosCharacterPreferencesService');
const { writeJsonAtomic } = require('./writeJsonAtomic');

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

function rootIdForPath(rootPath) {
  return `root:${crypto.createHash('sha1').update(rootPath).digest('hex')}`;
}

function sameDirectory(left, right) {
  return right?.isDirectory() && left.dev === right.dev && left.ino === right.ino
    && left.birthtimeMs === right.birthtimeMs;
}

function cachedIntakeSnapshot(cache) {
  if (!cache || ![1, 2].includes(cache.version) || !Object.hasOwn(cache, 'firstIntake')) return null;
  try {
    const ledger = cache.firstIntake;
    return { dates: ledger === null ? new Map() : readFirstIntake(ledger), ledger, error: null };
  } catch {
    // A damaged cache cannot supply reliable dates.
    return null;
  }
}

class CosLibraryService {
  constructor(options = {}) {
    if (!options.configPath || !options.cachePath) {
      throw new TypeError('CosLibraryService requires configPath and cachePath');
    }
    this.people = options.personPreferences || null;
    this.characters = options.characterPreferences || null;
    this.characterPinData = null;
    this.characterRevision = 0;
    this.configPath = options.configPath;
    this.cachePath = options.cachePath;
    this.intakePath = options.intakePath;
    this.autoIntakePath = options.autoIntakePath;
    this.intake = { dates: new Map(), ledger: null, error: null };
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
    this.exclusionService = options.exclusionService;
    this.approvedTrashRoots = new Set((options.approvedTrashRoots || []).filter(root => path.isAbsolute(root)).map(root => path.resolve(root)));
    this.trashingSets = new Map();
    this.deletedLocations = new Map();
    this.cacheWrite = Promise.resolve();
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

  async readIntake() {
    if (!this.intakePath) return this.intake;
    try {
      const ledger = await readJson(this.fs, this.intakePath);
      if (!ledger) throw new Error('找不到首次入库清单');
      return { dates: readFirstIntake(ledger), ledger, error: null };
    } catch (error) {
      const message = this.intake.ledger
        ? '首次入库清单未更新，正在使用上次成功读取的记录'
        : '首次入库清单不可用';
      console.warn('[Cos]', message, error.message);
      return { ...this.intake, error: message };
    }
  }

  async loadAutoIntake() {
    if (!this.autoIntakePath || this.autoIntake) return;
    try {
      const ledger = JSON.parse(await this.fs.readFile(this.autoIntakePath, 'utf8'));
      if (ledger?.version !== 1 || typeof ledger.baselineInitialized !== 'boolean'
        || !Array.isArray(ledger.knownIds) || ledger.knownIds.some(id => typeof id !== 'string' || !id.trim())
        || !ledger.discoveredAt || typeof ledger.discoveredAt !== 'object' || Array.isArray(ledger.discoveredAt)
        || Object.entries(ledger.discoveredAt).some(([id, time]) => !id.trim() || !Number.isFinite(time) || time <= 0)) {
        throw new Error('自动入库时间记录格式无效');
      }
      this.autoIntake = ledger;
    } catch (error) {
      if (error.code === 'ENOENT') {
        this.autoIntake = { version: 1, baselineInitialized: false, knownIds: [], discoveredAt: {} };
      } else {
        console.warn('[Cos] 自动入库时间记录未能读取，原文件已保留：', error.message);
      }
    }
  }

  recordAutoIntake(catalog, confirmedDates, baselineIds = []) {
    if (!this.autoIntake) return;
    const { baselineInitialized, knownIds, discoveredAt } = this.autoIntake;
    const known = new Set(knownIds);
    const discovered = new Map(Object.entries(discoveredAt));
    const seenAt = this.now();
    for (const id of [...baselineIds, ...catalog.sets.keys()]) {
      if (baselineInitialized && !known.has(id) && !confirmedDates.has(id)
        && !(catalog.sets.get(id)?.metadataAddedAt > 0) && !discovered.has(id)) {
        discovered.set(id, seenAt);
      }
      known.add(id);
    }
    if (!baselineInitialized || known.size !== knownIds.length || discovered.size !== Object.keys(discoveredAt).length) {
      this.autoIntake = {
        version: 1, baselineInitialized: true, knownIds: [...known], discoveredAt: Object.fromEntries(discovered)
      };
      this.autoIntakeDirty = true;
    }
  }

  async saveAutoIntake() {
    if (this.autoIntakeDirty) {
      try {
        await writeJsonAtomic(this.fs, this.autoIntakePath, this.autoIntake, { pretty: false });
        this.autoIntakeDirty = false;
      } catch (error) {
        console.warn('[Cos] 自动入库时间记录未能保存：', error.message);
      }
    }
  }

  async loadPersonData({ initial = false } = {}) {
    if (!this.people) return;
    let data;
    try {
      if (initial) await this.people.initialize();
      else await this.people.reloadMetadata();
      data = this.people.getData();
    } catch (error) {
      data = { likedIds: this.personData?.likedIds || [], metadataError: error.message };
    }
    this.applyPersonData(this.catalog, data);
    this.revision += 1;
  }

  applyPersonData(catalog, data = this.personData) {
    try {
      catalog.setPersonData(data);
      this.personData = data;
    } catch (error) {
      // Alias data is optional; even an application failure must preserve the index and personal pins.
      this.personData = { likedIds: data?.likedIds || [], personalError: data?.personalError, metadataError: error.message };
      catalog.setPersonData(this.personData);
    }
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

    const hasOnlineRoot = this.roots.some(root => root.status === 'online');
    const cache = await readJson(this.fs, this.cachePath).catch(() => null);
    await this.loadAutoIntake();
    const cachedIntake = this.intakePath ? cachedIntakeSnapshot(cache) : null;
    if (cachedIntake) this.intake = cachedIntake;
    // An online startup serves the previous snapshot until its background scan completes.
    // Offline startup and older caches without dates can still use the current ledger.
    if (!hasOnlineRoot || !cachedIntake) this.intake = await this.readIntake();
    if (cache && [1, 2].includes(cache.version)) {
      for (const location of Array.isArray(cache.deletedLocations) ? cache.deletedLocations : []) {
        if (typeof location?.locationId === 'string' && typeof location.setId === 'string'
          && typeof location.rootId === 'string' && typeof location.relativePath === 'string') {
          this.deletedLocations.set(location.locationId, location);
        }
      }
      if (cache.rootCatalogs && typeof cache.rootCatalogs === 'object' && !Array.isArray(cache.rootCatalogs)) {
        for (const root of this.roots) {
          if (Object.hasOwn(cache.rootCatalogs, root.id)) this.rootCatalogs.set(root.id, cache.rootCatalogs[root.id]);
        }
      } else if (Array.isArray(cache.catalog?.sets)) {
        await this.migrateSharedCache(cache);
      }
      this.replayDeletedLocations(this.rootCatalogs, this.roots);
      this.publishCatalog(this.buildCatalog());
      this.lastIndexedAt = cache.createdAt || null;
      this.cached = this.rootCatalogs.size > 0;
    }
    await this.loadPersonData({ initial: true });
    await this.loadCharacterPinData({ initial: true });
    // An offline cache can seed an initial baseline, but a later cache-only open is not a scan.
    if (!hasOnlineRoot && !this.autoIntake?.baselineInitialized && this.cached) {
      this.recordAutoIntake(this.catalog, this.intake.dates);
      await this.saveAutoIntake();
    }
    this.initialized = true;
    if (hasOnlineRoot) {
      this.backgroundRefresh = this.refresh().catch(() => {}).finally(() => {
        this.backgroundRefresh = null;
      });
    }
    return this.getStatus();
  }

  async migrateSharedCache(cache) {
    // Old snapshots combined physical roots. Split by location before validating them.
    const { catalog } = cache;
    for (const root of this.roots) {
      const sets = catalog.sets.flatMap(record => {
        const locations = Array.isArray(record?.locations)
          ? record.locations.filter(location => location?.rootId === root.id) : [];
        if (!locations.length) return [];
        return [{
          ...record,
          locations,
          media: Array.isArray(record.media) ? record.media.filter(media => media?.rootId === root.id)
            : record.media?.rootId === root.id ? record.media : null
        }];
      });
      const errors = Array.isArray(catalog.errors) ? catalog.errors.filter(error => error?.rootId === root.id) : [];
      this.rootCatalogs.set(root.id, { version: catalog.version || 1, sets, errors });
    }
    const backupPath = `${this.cachePath}.pre-3.4.json`;
    if (!await fileExists(this.fs, backupPath)) {
      await writeJsonAtomic(this.fs, backupPath, cache, { pretty: false }).catch(error => {
        console.warn('[Cos] 无法备份旧版索引：', error.message);
      });
    }
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  publish(type, payload) {
    for (const listener of this.listeners) listener({ type, payload });
  }

  async updateRootStatuses(roots = this.roots) {
    await Promise.all(roots.map(async (root) => {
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
      this.publishCatalog(this.buildCatalog());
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
    await this.loadPersonData();
    await this.loadCharacterPinData();
    await this.loadAutoIntake();
    const intake = await this.readIntake();
    const needsBaseline = this.autoIntake && !this.autoIntake.baselineInitialized;
    const baselineIds = needsBaseline ? [...this.catalog.sets.keys()] : [];
    const roots = this.roots.map(root => ({ ...root }));
    const rootCatalogs = new Map(this.rootCatalogs);
    await this.updateRootStatuses(roots);
    let refreshed = 0;
    const failures = [];
    for (const root of roots) {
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
      root.cacheError = null;
      if (errors.length && rootCatalogs.has(root.id)) {
        failures.push(...errors);
        // 仅个别子目录损坏：保留受损子目录的旧记录，其余健康套图正常更新。
        const failedRelPaths = new Set(errors.map((item) => item.relativePath).filter(Boolean));
        const previousSnapshot = rootCatalogs.get(root.id);
        const mergedSnapshot = next.exportSnapshot();
        // Retain failed *locations*, not all locations of a logical set with one failed copy.
        const previous = new CosCatalogService({ fs: this.fs });
        previous.importSnapshot(previousSnapshot, [root], { rootId: root.id });
        for (const record of previous.sets.values()) {
          const failed = record.locations.filter(location => failedRelPaths.has(location.relativePath));
          if (failed.length) mergedSnapshot.sets.push(previous.exportSet(record, failed));
        }
        rootCatalogs.set(root.id, mergedSnapshot);
        refreshed += 1;
        continue;
      }
      rootCatalogs.set(root.id, next.exportSnapshot());
      refreshed += 1;
    }
    this.pruneDeletedMedia(this.refreshDeletes || [], roots, rootCatalogs);
    // No await between replay and publication: a returning scan cannot overwrite a deletion.
    this.replayDeletedLocations(rootCatalogs, roots);
    const catalog = this.buildCatalog(roots, rootCatalogs);
    if (refreshed > 0 || (needsBaseline && rootCatalogs.size)) {
      this.recordAutoIntake(catalog, intake.dates, baselineIds);
    }
    // Readers must see the old catalog and dates until the replacement is complete.
    this.roots = roots;
    this.rootCatalogs = rootCatalogs;
    this.intake = intake;
    this.publishCatalog(catalog);
    if (refreshed) this.lastIndexedAt = this.now();
    this.cached = rootCatalogs.size > 0;
    await this.saveAutoIntake();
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

  buildCatalog(roots = this.roots, rootCatalogs = this.rootCatalogs) {
    const next = new CosCatalogService({ fs: this.fs });
    // Prefer online locations; keep each root's independent media snapshot on disk.
    const ordered = [...roots].sort((a,b) => Number(b.status === 'online') - Number(a.status === 'online'));
    for (const root of ordered) {
      if (!rootCatalogs.has(root.id)) continue;
      const snapshot = rootCatalogs.get(root.id);
      const part = new CosCatalogService({ fs: this.fs });
      try {
        part.importSnapshot(snapshot, [root], { rootId: root.id });
      } catch {
        rootCatalogs.delete(root.id);
        root.cacheError = this.catalog.makeError(root.id, '', {
          code: 'INVALID_ROOT_CACHE', message: '该 Cos 位置的缓存已损坏，将在磁盘可用时重建'
        });
        continue;
      }
      for (const record of part.sets.values()) next.ingestRecord(record);
      next.errors.push(...part.getErrors());
    }
    return next;
  }

  publishCatalog(catalog) {
    if (this.people) this.applyPersonData(catalog);
    this.applyCharacterPinData(catalog);
    catalog.firstIntakeDates = new Map([
      ...Object.entries(this.autoIntake?.discoveredAt || {}), ...this.intake.dates
    ]);
    for (const { id, metadataAddedAt } of catalog.sets.values()) {
      if (metadataAddedAt > 0) catalog.firstIntakeDates.set(id, metadataAddedAt);
    }
    this.catalog = catalog;
    this.summary = { ...EMPTY_SUMMARY, ...catalog.getSummary() };
    this.revision += 1;
  }

  async saveConfig(roots) {
    await writeJsonAtomic(this.fs, this.configPath, {
      version: 1,
      roots: roots.map(({ id, path: rootPath, label, kind }) => ({ id, path: rootPath, label, kind }))
    });
  }

  saveCache() {
    const next = this.cacheWrite.then(() => writeJsonAtomic(this.fs, this.cachePath, {
      version: 2,
      firstIntake: this.intake.ledger,
      rootCatalogs: Object.fromEntries(this.rootCatalogs),
      deletedLocations: [...this.deletedLocations.values()],
      createdAt: this.lastIndexedAt,
      summary: this.summary
    }, { pretty: false }));
    this.cacheWrite = next.catch(() => {});
    return next;
  }

  getStatus({ refreshing = Boolean(this.refreshing), includeRootPaths = false } = {}) {
    const rootReadErrors = this.roots.map(root => root.readError || root.cacheError).filter(Boolean);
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
      intakeError: this.intake.error,
      revision: this.revision,
      facets: this.catalog.getFacets(),
      errors: [...this.catalog.getErrors(), ...rootReadErrors]
    };
  }

  getPersonState() {
    const data = this.personData;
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
    return { personIds, likedIds: data?.likedIds || [], error: data?.personalError || data?.metadataError || null,
      revision: data?.revision || null, metadataError: data?.metadataError || null,
      personalError: data?.personalError || null, readAt: data?.readAt || null };
  }

  async reloadPersonState() {
    await this.loadPersonData();
    const state = this.getPersonState();
    this.publish('people', state);
    return state;
  }

  async setPersonLiked(id, liked) {
    id = this.getPersonState().personIds[id] || id;
    if (!this.people || !this.catalog.personGroups().has(id)) throw new Error('找不到可标记的人物');
    this.applyPersonData(this.catalog, await this.people.setLiked(id, liked));
    this.revision += 1;
    const state = this.getPersonState();
    this.publish('people', state);
    return state;
  }

  async loadCharacterPinData({ initial = false } = {}) {
    if (!this.characters) return;
    let data;
    try {
      if (initial) await this.characters.initialize();
      else await this.characters.reload();
      // Read the current snapshot, not an earlier result returned from the queue.
      data = this.characters.getData();
    } catch (error) {
      data = { ...this.characterPinData, error: error.message };
    }
    this.updateCharacterPinData(data);
  }

  applyCharacterPinData(catalog) {
    catalog.setCharacterPinData(this.characterPinData);
  }

  updateCharacterPinData(data) {
    this.characterPinData = data;
    this.applyCharacterPinData(this.catalog);
    this.characterRevision += 1;
  }

  getCharacterPinState() {
    return {
      pinnedIds: [...(this.characterPinData?.pinnedIds || [])],
      error: this.characterPinData?.error || null,
      revision: this.characterRevision,
      loaded: !this.characters || this.characterPinData?.loaded === true
    };
  }

  async reloadCharacterPinState() {
    if (!this.characters) return this.getCharacterPinState();
    await this.loadCharacterPinData();
    const state = this.getCharacterPinState();
    this.publish('characters', state);
    return state;
  }

  async setCharacterPinned(id, pinned) {
    if (!this.characters) throw new Error('角色置顶不可用');
    const name = characterNameFromId(id);
    if (!name || typeof pinned !== 'boolean') throw new Error('无效的角色置顶操作');
    if (pinned && !this.catalog.characterSets.has(name)) throw new Error('找不到可置顶的角色');
    await this.characters.setPinned(id, pinned);
    this.updateCharacterPinData(this.characters.getData());
    const state = this.getCharacterPinState();
    this.publish('characters', state);
    return state;
  }

  listCharacters(options) {
    // Character pins change only this list's membership and order.
    const snapshotRevision = this.characters ? `${this.revision}:${this.characterRevision}` : this.revision;
    return { ...this.catalog.listCharacters(options), snapshotRevision };
  }

  listLooks(options) {
    return { ...this.catalog.listLooks(options), snapshotRevision: this.revision };
  }

  listCosers(options) {
    return { ...this.catalog.listCosers(options), snapshotRevision: this.revision };
  }

  listWorks(options) {
    return { ...this.catalog.listWorks(options), snapshotRevision: this.revision };
  }

  listStyles(options) {
    return { ...this.catalog.listStyles(options), snapshotRevision: this.revision };
  }

  listSets(options) {
    const result = this.catalog.listSets(options);
    return {
      ...result, revision: this.revision, snapshotRevision: this.revision,
      items: result.items.map(item => this.withFavoriteTargets(item))
    };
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
    const findAvailableCopy = async (catalog) => {
      const bound = catalog.getLocation(setId, locationId);
      const preferred = catalog.getLocation(setId);
      const copies = catalog.sets.get(setId)?.locations || [];
      const ordered = new Set([
        preferNonempty && !bound?.media.length ? preferred : bound,
        preferred,
        ...copies.filter(copy => copy.media.length > 0),
        ...(preferNonempty ? [bound] : []),
        ...copies
      ]);
      for (const copy of ordered) {
        if (copy?.status !== 'online') continue;
        try {
          const metadata = JSON.parse(await this.fs.readFile(path.join(copy.albumPath, 'cosset.json'), 'utf8'));
          if (metadata?.schema === 'cosset/1' && metadata.id?.trim() === setId) return copy;
        } catch {
          // The indexed disk may have disconnected, or this copy's metadata may be damaged.
        }
      }
      return null;
    };

    const catalog = this.catalog;
    const current = await findAvailableCopy(catalog);
    // A parallel open/Finder request may already have rebuilt the index while we read.
    if (catalog !== this.catalog) return this.findSetAlbumLocation(setId, { locationId, refreshIfMissing: false, preferNonempty });
    if (current || !refreshIfMissing || this.configError || !this.roots.length) return current;
    // Regular opens, explicit album refreshes and Finder share one in-flight reindex.
    await (this.refreshing || this.refresh());
    return this.findSetAlbumLocation(setId, { locationId, refreshIfMissing: false, preferNonempty });
  }

  async resolveSetAlbumPath(setId, options = {}) {
    return (await this.findSetAlbumLocation(setId, options))?.albumPath || null;
  }

  async getSetImagesPage(setId, options = {}) {
    const { locationId, forceRefresh, refreshIfMissing = true } = options;
    if (this.wasSetTrashed(setId, locationId)) {
      return { success: false, images: [], totalCount: 0, code: 'SET_TRASHED', error: '套图已移到废纸篓' };
    }
    if (forceRefresh && this.refreshing) await this.refreshing.catch(() => {});
    const firstPage = !options.offset;
    // Once bound, pagination uses that exact snapshot without probing or scanning the library.
    let location = firstPage || forceRefresh
      ? await this.findSetAlbumLocation(setId, { locationId, refreshIfMissing, preferNonempty: !forceRefresh })
      : this.catalog.getLocation(setId, locationId);
    const record = this.catalog.sets.get(setId);
    if (location?.status !== 'online' || !record) {
      if (this.wasSetTrashed(setId, locationId)) {
        return { success: false, images: [], totalCount: 0, code: 'SET_TRASHED', error: '套图已移到废纸篓' };
      }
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
          const reconnected = await this.findSetAlbumLocation(setId, { locationId: location.locationId, refreshIfMissing });
          if (reconnected && reconnected.albumPath !== location.albumPath) {
            return this.getSetImagesPage(setId, { ...options, locationId: reconnected.locationId });
          }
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
        const updated = this.catalog.exportSet(record, copies);
        // A photo refresh changes media, not the dates this root supplied at indexing.
        // Keep the root's own dates rather than copying the merged values from another root.
        updated.mediaDate = 0;
        updated.metadataAddedAt = null;
        snapshot.sets = snapshot.sets.filter(item => {
          if (item.id !== setId) return true;
          if (item.mediaDate > 0 && !updated.mediaDate) updated.mediaDate = item.mediaDate;
          if (item.metadataAddedAt > 0
            && (!updated.metadataAddedAt || item.metadataAddedAt < updated.metadataAddedAt)) {
            updated.metadataAddedAt = item.metadataAddedAt;
          }
          return false;
        });
        snapshot.sets.push(updated);
      }
      this.summary = { ...EMPTY_SUMMARY, ...this.catalog.getSummary() };
      this.revision += 1;
      this.publish('set', { setId, locationId: location.locationId, revision: this.revision });
      // Keep the current nonempty copy; if it was emptied, use another nonempty online copy.
      const preferred = this.catalog.getLocation(setId);
      if (!location.media.length && preferred !== location) {
        const rebound = await this.findSetAlbumLocation(setId, {
          locationId: preferred.locationId, refreshIfMissing: false, preferNonempty: true
        });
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

  wasSetTrashed(setId, locationId) {
    if (locationId && this.deletedLocations.get(locationId)?.setId === setId) return true;
    return !this.catalog.sets.has(setId) && [...this.deletedLocations.values()].some(item => item.setId === setId);
  }

  replayDeletedLocations(snapshots, roots) {
    if (!this.deletedLocations.size) return;
    for (const root of roots) {
      const snapshot = snapshots.get(root.id);
      if (!Array.isArray(snapshot?.sets)) continue;
      const deletedCopies = new Map([...this.deletedLocations.values()].filter(item => item.rootId === root.id)
        .flatMap(item => [
          [item.locationId, item],
          // A scan can read the metadata just before trash, then fail to stat
          // the gone directory and emit a legacy path-only location ID.
          [makeLocationId(root.id, item.relativePath), item]
        ]));
      if (!deletedCopies.size) continue;
      const stale = snapshot.sets.flatMap(record => (Array.isArray(record?.locations) ? record.locations : [])
        .flatMap(copy => {
          if (copy?.rootId !== root.id || typeof copy.relativePath !== 'string') return [];
          const locationId = copy.locationId || makeLocationId(root.id, copy.relativePath);
          const deleted = deletedCopies.get(locationId);
          return deleted?.setId === record.id && deleted.relativePath === copy.relativePath
            ? [{ setId: record.id, locationId }] : [];
        }));
      if (!stale.length) continue;
      const catalog = new CosCatalogService({ fs: this.fs });
      try {
        catalog.importSnapshot(snapshot, [root], { rootId: root.id });
      } catch {
        // buildCatalog handles corrupt snapshots; do not publish any of their entries.
        continue;
      }
      for (const item of stale) catalog.removeSetLocation(item.setId, item.locationId);
      snapshots.set(root.id, catalog.exportSnapshot());
    }
  }

  async readTrashSetIdentity(albumPath, setId) {
    const directory = await this.fs.lstat(albumPath);
    if (!directory.isDirectory() || await this.fs.realpath(albumPath) !== albumPath) {
      throw new Error('不允许移除符号链接或非真实套图目录');
    }
    const metadataPath = path.join(albumPath, 'cosset.json');
    const handle = await this.fs.open(metadataPath,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    let metadata;
    try {
      const before = await handle.stat();
      if (!before.isFile()) throw new Error('套图元数据不是普通文件');
      metadata = parseExclusionJson(await handle.readFile('utf8'));
      const after = await this.fs.lstat(metadataPath);
      if (!after.isFile() || before.dev !== after.dev || before.ino !== after.ino
        || before.ctimeMs !== after.ctimeMs) throw new Error('套图元数据已变化，请刷新图库后重试');
    } finally {
      await handle.close();
    }
    if (metadata?.schema !== 'cosset/1' || typeof metadata.id !== 'string' || metadata.id.trim() !== setId) {
      throw new Error('套图元数据与所选套图不一致');
    }
    if (!sameDirectory(directory, await this.fs.lstat(albumPath))) throw new Error('套图目录已变化');
    return { directory, metadata };
  }

  trashSet(setId, { locationId } = {}, deps = {}) {
    if (typeof setId !== 'string' || !setId || (locationId !== undefined && typeof locationId !== 'string')) {
      return Promise.resolve({ success: false, error: '无效的套图位置' });
    }
    if (this.trashingSets.has(setId)) {
      return Promise.resolve({ success: false, code: 'SET_TRASH_IN_PROGRESS', error: '正在移到废纸篓，请稍候' });
    }
    const work = this.enqueueConfigOp(() => this.trashSetOnce(setId, locationId, deps))
      .catch(error => ({ success: false, error: error.code ? `无法校验套图目录或元数据：${error.message}` : error.message }))
      .finally(() => this.trashingSets.delete(setId));
    this.trashingSets.set(setId, work);
    return work;
  }

  async trashSetOnce(setId, locationId, { trashItem, favorites, exclusionService = this.exclusionService }) {
    if (!exclusionService || typeof trashItem !== 'function') throw new Error('整套移到废纸篓未配置');
    if (this.wasSetTrashed(setId, locationId)) throw new Error('套图已移到废纸篓');
    if (!locationId && [...this.deletedLocations.values()].some(item => item.setId === setId)) {
      throw new Error('套图位置已变化，请重新选择套图');
    }
    const onlineCopies = () => this.catalog.sets.get(setId)?.locations.filter(copy => copy.status === 'online') || [];
    if (onlineCopies().length > 1) throw new Error('套图有多个在线副本，无法安全移到废纸篓');
    const location = this.catalog.getLocation(setId, locationId);
    const root = this.roots.find(candidate => candidate.id === location?.rootId);
    if (location?.status !== 'online' || root?.status !== 'online') throw new Error('套图所在磁盘当前不可用');
    const rootReal = await this.fs.realpath(root.path);
    if (root.kind !== 'sets' || !this.approvedTrashRoots.has(rootReal)) {
      throw new Error('只允许从已批准的正式 300 套图库移除整套');
    }
    const { relativePath } = location;
    const albumPath = path.resolve(rootReal, relativePath);
    if (path.dirname(albumPath) !== rootReal || path.basename(albumPath) !== relativePath
      || path.resolve(root.path, relativePath) !== location.albumPath) {
      throw new Error('只允许移除正式图库的直接子目录');
    }
    const { directory, metadata } = await this.readTrashSetIdentity(albumPath, setId);
    const targetId = makeLocationId(root.id, relativePath, directory);
    if (targetId !== location.locationId) throw new Error('套图目录已变化，请刷新图库后重试');
    const cosers = Array.isArray(metadata.cosers)
      ? [...new Set(metadata.cosers.filter(value => typeof value === 'string').map(value => value.trim()).filter(Boolean))]
      : [];
    const title = typeof metadata.display_name === 'string' ? metadata.display_name : location.relativePath;
    const originalName = typeof metadata.original_name === 'string' ? metadata.original_name : '';
    const captured = await favorites?.captureTrashedSetFavorites(location.albumPath, directory, { setId });
    const { opId } = await exclusionService.beginPending({
      op_id: crypto.randomUUID(),
      action: 'user_deleted',
      set_id: setId,
      coser: cosers[0] || '',
      cosers,
      release_no: extractReleaseNo(metadata.release_no) || extractReleaseNo(originalName) || extractReleaseNo(title),
      title,
      original_name: originalName,
      folder_name: relativePath,
      source_keys: [],
      merged_sources: metadata.merged_sources ?? [],
      video_301_status: 'untouched',
      reason: '用户在 Viewer 中删除，后续增量勿再下载入库'
    });

    // Keep validation failures separate from ambiguous OS trash failures: here
    // the shell has not run at all, so this operation's pending entry can go.
    try {
      if (await this.fs.realpath(root.path) !== rootReal) throw new Error('套图库根目录已变化');
      const current = await this.readTrashSetIdentity(albumPath, setId);
      if (!sameDirectory(directory, current.directory) || onlineCopies().length !== 1
        || onlineCopies()[0].locationId !== targetId) throw new Error('套图位置已变化，请刷新图库后重试');
    } catch (error) {
      await exclusionService.rollbackPending(opId).catch(() => {
        throw new Error('未移除套图，但排除记录回滚失败，请核对不保留清单');
      });
      throw error;
    }
    try {
      await trashItem(albumPath);
    } catch {
      const current = await this.fs.lstat(albumPath).catch(() => null);
      if (!sameDirectory(directory, current)) throw new Error('废纸篓操作结果不确定；已保留排除记录，请核对目录和不保留清单');
      await exclusionService.rollbackPending(opId).catch(() => {
        throw new Error('未移除套图，但排除记录回滚失败，请核对不保留清单');
      });
      throw new Error('无法将套图移到废纸篓，原目录仍在');
    }

    this.deletedLocations.set(targetId, {
      setId, locationId: targetId, rootId: root.id, relativePath, dev: directory.dev, ino: directory.ino
    });
    const warnings = [];
    await exclusionService.commitPending(opId).catch(() => {
      warnings.push('套图已移入废纸篓，但排除记录状态待核验');
    });
    if (favorites) {
      try {
        await favorites.removeTrashedSetFavorites(captured);
      } catch {
        warnings.push('收藏未能清理');
      }
    }
    this.replayDeletedLocations(this.rootCatalogs, this.roots);
    this.catalog.removeSetLocation(setId, targetId);
    if (this.catalog.sets.has(setId)) {
      // Recompute merged aliases and other metadata from the remaining roots.
      this.publishCatalog(this.buildCatalog());
    } else {
      this.summary = { ...EMPTY_SUMMARY, ...this.catalog.getSummary() };
      this.revision += 1;
    }
    const update = {
      setId, locationId: targetId, revision: this.revision, trashed: true,
      ...(!this.catalog.sets.has(setId) && { removedSetId: setId })
    };
    this.publish('set', update);
    this.publish('status', { ...this.getStatus(), ...update });
    await this.saveCache().catch(() => warnings.push('索引缓存未能保存'));
    return { success: true, ...update, ...(warnings.length && { partialFailure: true, warning: warnings.join('；') }) };
  }

  pruneDeletedMedia(deletedPaths, roots = this.roots, rootCatalogs = this.rootCatalogs) {
    let changed = false;
    for (const target of deletedPaths) {
      for (const root of roots) {
        const relative = path.relative(root.path, target);
        if (!relative || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
        const directory = relative.split(path.sep)[0];
        const snapshot = rootCatalogs.get(root.id);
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
