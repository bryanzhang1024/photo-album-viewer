const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { intakeTimestamp, RECENT_COS_SORT, RECENT_SET_LIMIT } = require('../../common/cosFirstIntake');
const { SUPPORTED_FORMATS } = require('./FileSystemService');

const MIXED_LOOK_ID = 'look:__mixed__';
const UNSPECIFIED_LOOK_ID = 'look:__unspecified__';
const UNKNOWN_COSER_ID = 'coser:__unknown__';
const SINGLETON_COSERS_ID = 'coser:__singletons__';
const DEFAULT_PAGE_SIZE = 100;
const SET_LIST_CACHE_LIMIT = 32;
const INDEX_CONCURRENCY = 16;
const EARLIEST_MEDIA_DATE = Date.UTC(2010, 0, 1);
const DAY_MS = 86400000;

const SPECIAL_LOOKS = new Map([
  [MIXED_LOOK_ID, '混合造型'],
  [UNSPECIFIED_LOOK_ID, '未细分']
]);

function naturalCompare(left, right) {
  return String(left || '').localeCompare(String(right || ''), undefined, {
    numeric: true,
    sensitivity: 'base'
  });
}

function compareSetTitles(a, b) {
  return naturalCompare(a.displayName, b.displayName) || naturalCompare(a.id, b.id);
}

function uniqueStrings(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value
    .filter((item) => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean))];
}

function makeEntityId(kind, name) {
  return `${kind}:${name}`;
}

function entityName(id, kind) {
  const prefix = `${kind}:`;
  return typeof id === 'string' && id.startsWith(prefix) ? id.slice(prefix.length) : null;
}

function makeMediaId(rootId, setRelativePath, fileName) {
  return `media:${crypto
    .createHash('sha1')
    .update(`${rootId}\0${setRelativePath}\0${fileName}`)
    .digest('hex')}`;
}

function makeLocationId(rootId, relativePath, stat) {
  // Directory identity survives a rename; path-based IDs let old/offline caches load.
  const identity = stat?.ino ? `${stat.ino}:${stat.birthtimeMs}` : relativePath;
  return `location:${crypto.createHash('sha1').update(`${rootId}\0${identity}`).digest('hex')}`;
}

function preferredLocation(locations) {
  return locations.find(location => location.status === 'online' && location.media.length)
    || locations.find(location => location.status === 'online')
    || locations.find(location => location.media.length)
    || locations[0];
}

function toLocationDto({ locationId, rootId, relativePath, status, media }) {
  return { locationId, rootId, relativePath, status, imageCount: media.length, empty: !media.length,
    coverMediaId: media[0]?.id || null };
}

function belongsToLocation(relativePath, locationPath) {
  return typeof relativePath === 'string' && typeof locationPath === 'string'
    && !path.isAbsolute(relativePath) && !relativePath.includes('\0')
    && !relativePath.split(path.sep).includes('..') && relativePath.startsWith(`${locationPath}${path.sep}`);
}

function isAlbumRelativePath(value) {
  return typeof value === 'string' && Boolean(value) && value === path.basename(value)
    && value !== '..' && value !== '.' && !value.includes('\0');
}

function validateCachedSet(record, rootId) {
  if (typeof record?.id !== 'string' || !record.id.trim() || !Array.isArray(record.locations)
    || !record.locations.length) {
    throw new TypeError('Invalid Cos cached set');
  }
  const textFields = [record.displayName, record.originalName, record.type];
  const tagFields = [record.kinds, record.cosers, record.characters, record.looks, record.works, record.themes];
  if (textFields.some(value => value !== undefined && typeof value !== 'string')
    || tagFields.some(value => value !== undefined && (!Array.isArray(value)
      || value.some(tag => typeof tag !== 'string')))
    || (record.lastModified !== undefined && !Number.isFinite(record.lastModified))) {
    throw new TypeError('Invalid Cos cached set');
  }
  const folders = new Set();
  for (const location of record.locations) {
    if (location?.rootId !== rootId || !isAlbumRelativePath(location.relativePath)
      || (location.locationId !== undefined && (typeof location.locationId !== 'string' || !location.locationId))
      || (location.mediaPaths !== undefined && (!Array.isArray(location.mediaPaths)
        || location.mediaPaths.some(file => !belongsToLocation(file, location.relativePath))))) {
      throw new TypeError('Invalid Cos cached location');
    }
    folders.add(location.relativePath);
  }
  const validFile = file => {
    const directory = typeof file === 'string' ? file.split(path.sep, 1)[0] : null;
    return folders.has(directory) && belongsToLocation(file, directory);
  };
  const { media } = record;
  if (media == null) return;
  let valid;
  if (Array.isArray(media)) {
    valid = media.every(item => item?.rootId === rootId && validFile(item.relativePath)
      && (item.id === undefined || typeof item.id === 'string'));
  } else if (media.rootId === rootId && Array.isArray(media.paths)) {
    valid = media.paths.every(validFile);
  } else {
    valid = media.rootId === rootId && folders.has(media.directory) && Array.isArray(media.names)
      && media.names.every(name => typeof name === 'string' && !path.isAbsolute(name)
        && !name.split(path.sep).includes('..') && validFile(path.join(media.directory, name)));
  }
  if (!valid) throw new TypeError('Invalid Cos cached media');
}

function paginate(items, options = {}) {
  const requestedOffset = Number(options.offset);
  const requestedLimit = Number(options.limit);
  const offset = Number.isFinite(requestedOffset) ? Math.max(0, Math.floor(requestedOffset)) : 0;
  const limit = Number.isFinite(requestedLimit)
    ? Math.max(1, Math.floor(requestedLimit))
    : DEFAULT_PAGE_SIZE;

  return {
    items: items.slice(offset, offset + limit),
    total: items.length,
    offset,
    limit
  };
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index], index);
    }
  }

  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

class CosCatalogService {
  constructor(options = {}) {
    this.fs = options.fs || fs.promises;
    this.supportedFormats = new Set(
      (options.supportedFormats || SUPPORTED_FORMATS).map((extension) => extension.toLowerCase())
    );
    this.reset();
  }

  reset() {
    this.sets = new Map();
    this.mediaPaths = new Map();
    this.setIdsByAlbumPath = new Map();
    this.errors = [];
    this.characterSets = new Map();
    this.coserSets = new Map();
    this.characterLookSets = new Map();
    this.personGroupsCache = null;
    this.setListCache = new Map();
  }

  clearSetListCache() {
    this.setListCache.clear();
  }

  async buildIndex(roots, options = {}) {
    this.reset();
    const normalizedRoots = this.normalizeRoots(roots);
    const tasks = [];

    for (let rootIndex = 0; rootIndex < normalizedRoots.length; rootIndex += 1) {
      const root = normalizedRoots[rootIndex];
      try {
        const entries = await this.fs.readdir(root.path, { withFileTypes: true });
        entries
          .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
          .sort((left, right) => naturalCompare(left.name, right.name))
          .forEach((entry) => tasks.push({ root, rootIndex, folderName: entry.name }));
      } catch (error) {
        this.errors.push(this.makeError(root.id, '', error));
      }
    }

    let processed = 0;
    const parsed = await mapWithConcurrency(tasks, options.concurrency || INDEX_CONCURRENCY, async (task) => {
      const result = await this.parseSetDirectory(task);
      processed += 1;
      if (typeof options.onProgress === 'function') {
        options.onProgress({ processed, total: tasks.length, rootId: task.root.id });
      }
      return result;
    });

    parsed.filter(Boolean).forEach((record) => this.ingestRecord(record));

    return {
      setCount: this.sets.size,
      characterCount: this.characterSets.size,
      coserCount: this.coserSets.size - (this.coserSets.has(UNKNOWN_COSER_ID) ? 1 : 0),
      coserCategoryCount: this.coserSets.size,
      lookCount: this.countDistinctLooks(),
      imageCount: [...this.sets.values()].reduce((total, record) => total + record.imageCount, 0),
      errorCount: this.errors.length
    };
  }

  normalizeRoots(roots) {
    if (!Array.isArray(roots)) return [];
    const seen = new Set();
    return roots.map((root, index) => {
      if (!root || typeof root.path !== 'string' || !path.isAbsolute(root.path)) {
        throw new TypeError(`Cos library root ${index + 1} must have an absolute path`);
      }
      const id = typeof root.id === 'string' && root.id.trim() ? root.id.trim() : `root-${index + 1}`;
      if (seen.has(id)) throw new TypeError(`Duplicate Cos library root id: ${id}`);
      seen.add(id);
      return {
        id,
        path: path.resolve(root.path),
        kind: root.kind || (path.basename(root.path).startsWith('400') ? 'collections' : 'sets'),
        label: typeof root.label === 'string' && root.label.trim() ? root.label.trim() : path.basename(root.path)
      };
    });
  }

  async parseSetDirectory({ root, folderName }) {
    const setPath = path.join(root.path, folderName);
    const metadataPath = path.join(setPath, 'cosset.json');

    try {
      const [rawMetadata, entries, folderStat] = await Promise.all([
        this.fs.readFile(metadataPath, 'utf8'),
        this.fs.readdir(setPath, { withFileTypes: true }),
        this.fs.stat?.(setPath).catch(() => null)
      ]);
      const metadata = JSON.parse(rawMetadata);
      if (!metadata || metadata.schema !== 'cosset/1' || typeof metadata.id !== 'string' || !metadata.id.trim()) {
        throw new Error('Invalid cosset/1 metadata');
      }

      const relativePath = folderName;
      const media = await this.readSetMedia(setPath, root.id, relativePath, entries);
      const mediaDate = media.length ? await this.readMediaDate(media[0].absolutePath) : 0;
      const metadataAddedAt = intakeTimestamp(metadata.added_at);

      return {
        id: metadata.id.trim(),
        displayName: typeof metadata.display_name === 'string' && metadata.display_name.trim()
          ? metadata.display_name.trim()
          : folderName,
        originalName: typeof metadata.original_name === 'string' ? metadata.original_name : '',
        kinds: [root.kind],
        cosers: uniqueStrings(metadata.cosers),
        characters: uniqueStrings(metadata.characters),
        looks: uniqueStrings(metadata.looks),
        works: uniqueStrings(metadata.works),
        themes: uniqueStrings(metadata.themes),
        type: typeof metadata.type === 'string' ? metadata.type : '',
        locations: [{ locationId: makeLocationId(root.id, relativePath, folderStat), rootId: root.id, relativePath,
          albumPath: setPath, status: 'online', media }],
        imageCount: media.length,
        lastModified: folderStat?.mtimeMs || 0,
        mediaDate,
        metadataAddedAt: metadataAddedAt > 0 ? metadataAddedAt : null,
        coverMediaId: media[0]?.id || null,
        status: 'online',
        media
      };
    } catch (error) {
      this.errors.push(this.makeError(root.id, folderName, error));
      return null;
    }
  }

  async readMediaDate(absolutePath) {
    try {
      const stat = await this.fs.stat?.(absolutePath);
      const mtimeMs = stat?.mtimeMs;
      return Number.isFinite(mtimeMs) && mtimeMs >= EARLIEST_MEDIA_DATE && mtimeMs <= Date.now() + DAY_MS
        ? mtimeMs : 0;
    } catch {
      return 0;
    }
  }

  async readSetMedia(setPath, rootId, relativePath, entries) {
    const media = [];
    const visit = async (directory, children) => {
      for (const entry of children) {
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
        const absolutePath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          await visit(absolutePath, await this.fs.readdir(absolutePath, { withFileTypes: true }));
        } else if (entry.isFile() && this.supportedFormats.has(path.extname(entry.name).toLowerCase())) {
          const name = path.relative(setPath, absolutePath);
          media.push({ id: makeMediaId(rootId, relativePath, name), name, rootId,
            relativePath: path.join(relativePath, name), absolutePath });
        }
      }
    };
    await visit(setPath, entries || await this.fs.readdir(setPath, { withFileTypes: true }));
    return media.sort((left, right) => naturalCompare(left.name, right.name));
  }

  replaceLocationMedia(record, location, media) {
    for (const item of location.media) this.mediaPaths.delete(item.id);
    for (const item of media) if (item.absolutePath) this.mediaPaths.set(item.id, item.absolutePath);
    location.media = media;
    location.imageMetadata = null;
    this.selectLocation(record);
    this.clearSetListCache();
  }

  selectLocation(record) {
    const location = preferredLocation(record.locations);
    if (!location) return;
    record.locationId = location.locationId;
    record.status = location.status;
    record.media = location.media;
    record.imageCount = location.media.length;
    record.coverMediaId = location.media[0]?.id || null;
  }

  getLocation(setId, locationId) {
    const record = this.sets.get(setId);
    return record?.locations.find(location => location.locationId === (locationId || record.locationId));
  }

  makeError(rootId, relativePath, error) {
    return {
      rootId,
      relativePath,
      code: error?.code || 'INVALID_METADATA',
      message: error?.message || String(error)
    };
  }

  ingestRecord(record) {
    this.clearSetListCache();
    for (const location of record.locations) {
      if (location.albumPath) this.setIdsByAlbumPath.set(location.albumPath, record.id);
      for (const item of location.media) if (item.absolutePath) this.mediaPaths.set(item.id, item.absolutePath);
    }
    const existing = this.sets.get(record.id);
    if (existing) {
      existing.lastModified = Math.max(existing.lastModified || 0, record.lastModified || 0);
      // Keep the first known work date in index order, even if another copy has a different mtime.
      existing.mediaDate ||= record.mediaDate || 0;
      if (record.metadataAddedAt > 0
        && (!existing.metadataAddedAt || record.metadataAddedAt < existing.metadataAddedAt)) {
        existing.metadataAddedAt = record.metadataAddedAt;
      }
      existing.locations.push(...record.locations);
      existing.kinds = uniqueStrings([...existing.kinds, ...record.kinds]);
      this.selectLocation(existing);
      return;
    }
    this.selectLocation(record);

    record.searchText = [
      record.displayName,
      record.originalName,
      ...record.cosers,
      ...record.characters,
      ...record.looks,
      ...record.works,
      ...record.themes,
      record.type
    ].join('\n').toLocaleLowerCase();
    this.sets.set(record.id, record);
    this.addRecordToIndexes(record);
  }

  addRecordToIndexes(record) {
    this.personGroupsCache = null;
    record.characters.forEach((character) => {
      this.addToSetMap(this.characterSets, character, record.id);
      const lookMap = this.ensureMap(this.characterLookSets, character);
      this.lookIdsForRecord(record).forEach((lookId) => this.addToSetMap(lookMap, lookId, record.id));
    });

    const cosers = record.cosers.length > 0 ? record.cosers : [UNKNOWN_COSER_ID];
    cosers.forEach((coser) => this.addToSetMap(this.coserSets, coser, record.id));
  }

  lookIdsForRecord(record) {
    if (record.looks.length === 0) return [UNSPECIFIED_LOOK_ID];
    if (record.characters.length > 1 && record.looks.length > 1) return [MIXED_LOOK_ID];
    return record.looks.map((look) => makeEntityId('look', look));
  }

  addToSetMap(map, key, setId) {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(setId);
  }

  ensureMap(map, key) {
    if (!map.has(key)) map.set(key, new Map());
    return map.get(key);
  }

  countDistinctLooks() {
    const looks = new Set();
    this.sets.forEach((record) => record.looks.forEach((look) => looks.add(look)));
    return looks.size;
  }

  exportSet(record, locations = record.locations) {
    const selected = preferredLocation(locations);
    return {
      ...this.toSetDto(record, selected),
      mediaDate: record.mediaDate || 0,
      metadataAddedAt: record.metadataAddedAt ?? null,
      locations: locations.map(location => ({ ...toLocationDto(location),
        // Retain v3's top-level media for the selected copy. Store other copies alongside their location.
        ...(location !== selected && location.media.length ? { mediaPaths: location.media.map(item => item.relativePath) } : {})
      })),
      media: selected?.media.length
        ? { rootId: selected.rootId, paths: selected.media.map(item => item.relativePath) } : null
    };
  }

  exportSnapshot() {
    return { version: 3, sets: [...this.sets.values()].map(record => this.exportSet(record)), errors: this.getErrors() };
  }

  importSnapshot(snapshot, roots = [], { rootId: strictRootId } = {}) {
    if (!snapshot || ![1, 2, 3].includes(snapshot.version) || !Array.isArray(snapshot.sets)) {
      throw new TypeError('Unsupported Cos catalog snapshot');
    }

    if (strictRootId && snapshot.errors !== undefined && (!Array.isArray(snapshot.errors)
      || snapshot.errors.some(error => error?.rootId !== strictRootId
        || typeof error.relativePath !== 'string' || typeof error.message !== 'string'))) {
      throw new TypeError('Invalid Cos cached errors');
    }
    this.reset();
    const rootMap = new Map(roots.map((root) => [root.id, root]));
    this.errors = Array.isArray(snapshot.errors)
      ? snapshot.errors.map((error) => ({ ...error }))
      : [];

    snapshot.sets.forEach((cached) => {
      if (strictRootId) validateCachedSet(cached, strictRootId);
      const cachedMedia = Array.isArray(cached.media) ? cached.media
        : cached.media?.paths?.map(relativePath => ({ rootId: cached.media.rootId, relativePath }))
          || cached.media?.names?.map(name => ({ rootId: cached.media.rootId,
            relativePath: path.join(cached.media.directory, name) })) || [];
      const locations = (Array.isArray(cached.locations) ? cached.locations : []).flatMap(location => {
        const { rootId, relativePath } = location;
        const root = rootMap.get(rootId);
        if (!root || !isAlbumRelativePath(relativePath)) return [];
        const status = root.status === 'online' ? 'online' : 'offline';
        const albumPath = path.join(root.path, relativePath);
        const paths = Array.isArray(location.mediaPaths)
          ? location.mediaPaths.map(relativePath => ({ relativePath }))
          : cachedMedia.filter(item => item.rootId === rootId);
        const media = paths.filter(item => belongsToLocation(item.relativePath, relativePath)).map(item => {
          const name = path.relative(relativePath, item.relativePath);
          return { id: item.id || makeMediaId(rootId, relativePath, name), name, rootId,
            relativePath: item.relativePath, absolutePath: status === 'online' ? path.join(root.path, item.relativePath) : null };
        });
        return [{ locationId: location.locationId || makeLocationId(rootId, relativePath), rootId,
          relativePath, albumPath, status, media }];
      });
      const record = {
        id: cached.id,
        displayName: cached.displayName || locations[0]?.relativePath || cached.id,
        originalName: typeof cached.originalName === 'string' ? cached.originalName : '',
        kinds: uniqueStrings(cached.kinds).length ? uniqueStrings(cached.kinds) : locations.map(l => {
          const root = rootMap.get(l.rootId);
          return root?.kind || (path.basename(root?.path || '').startsWith('400') ? 'collections' : 'sets');
        }),
        cosers: uniqueStrings(cached.cosers),
        characters: uniqueStrings(cached.characters),
        looks: uniqueStrings(cached.looks),
        works: uniqueStrings(cached.works),
        themes: uniqueStrings(cached.themes),
        type: typeof cached.type === 'string' ? cached.type : '',
        locations,
        imageCount: 0,
        lastModified: Number.isFinite(cached.lastModified) ? cached.lastModified : 0,
        mediaDate: Number.isFinite(cached.mediaDate) && cached.mediaDate > 0 ? cached.mediaDate : 0,
        metadataAddedAt: Number.isFinite(cached.metadataAddedAt) && cached.metadataAddedAt > 0
          ? cached.metadataAddedAt : null,
        coverMediaId: null,
        status: 'offline',
        media: []
      };
      this.ingestRecord(record);
    });

    return {
      setCount: this.sets.size,
      errorCount: this.errors.length
    };
  }

  setPersonData(data) {
    const names = new Map((data?.identity?.people || []).map(p => [p.canonical_name, p]));
    const aliases = new Map();
    for (const match of data?.identity?.automatic_matches || []) {
      if (match.status !== 'confirmed') continue;
      aliases.set(`${match.set_id}\0${match.original_alias}`, {
        person_id: match.person_id || makeEntityId('coser', match.canonical_name), canonical_name: match.canonical_name
      });
    }
    this.clearSetListCache();
    this.personData = data;
    this.personGroupsCache = null;
    this.personByName = names;
    this.personAliases = aliases;
  }

  personGroups() {
    if (this.personGroupsCache) return this.personGroupsCache;
    const groups = new Map();
    for (const record of this.sets.values()) {
      for (const credit of record.cosers.length ? record.cosers : [UNKNOWN_COSER_ID]) {
        const person = this.personAliases?.get(`${record.id}\0${credit}`) || this.personByName?.get(credit);
        const id = person?.person_id || (credit === UNKNOWN_COSER_ID ? credit : makeEntityId('coser', credit));
        if (!groups.has(id)) groups.set(id, { id, name: person?.canonical_name || (credit === UNKNOWN_COSER_ID ? '未署名' : credit), setIds: new Set(), aliases: new Set() });
        groups.get(id).setIds.add(record.id);
        groups.get(id).aliases.add(credit);
      }
    }
    this.personGroupsCache = groups;
    return groups;
  }

  isPersonLiked(id) { return (this.personData?.likedIds || []).includes(id); }

  listPeople(options = {}) {
    const query = typeof options.query === 'string' ? options.query.trim().toLocaleLowerCase() : '';
    const singletonIds = new Set();
    let singletonCount = 0;
    const items = [];
    for (const g of this.personGroups().values()) {
      const liked = this.isPersonLiked(g.id);
      if (options.likedOnly && !liked) continue;
      if (query && ![g.name, ...g.aliases].some(n => n.toLocaleLowerCase().includes(query))) continue;
      if (options.groupSingletons && !query && !liked && g.id !== UNKNOWN_COSER_ID && g.setIds.size === 1) {
        singletonCount += 1;
        for (const id of g.setIds) singletonIds.add(id);
      } else items.push({ id: g.id, name: g.name, liked, setCount: g.setIds.size, coverMediaId: this.firstCover(g.setIds) });
    }
    if (singletonIds.size) items.push({ id: SINGLETON_COSERS_ID, name: '其他', liked: false, coserCount: singletonCount, setCount: singletonIds.size, coverMediaId: this.firstCover(singletonIds) });
    const rank = item => item.liked ? 0 : item.id === SINGLETON_COSERS_ID ? 1 : item.id === UNKNOWN_COSER_ID ? 2 : 3;
    items.sort((a, b) => rank(a) - rank(b) || naturalCompare(a.name, b.name) || naturalCompare(a.id, b.id));
    return { ...paginate(items, options), likedCount: [...this.personGroups().keys()].filter(id => this.isPersonLiked(id)).length };
  }

  listCharacters(options = {}) {
    const items = [...this.characterSets.entries()]
      .map(([name, setIds]) => this.makeEntityCard('character', name, setIds))
      .filter((item) => this.matchesEntityQuery(item, options.query))
      .sort((left, right) => naturalCompare(left.name, right.name));
    return paginate(items, options);
  }

  listCosers(options = {}) {
    if (this.personData) return this.listPeople(options);
    const query = typeof options.query === 'string' ? options.query.trim() : '';
    const shouldGroupSingletons = options.groupSingletons === true && !query;
    const singletonEntries = shouldGroupSingletons
      ? [...this.coserSets.entries()].filter(([key, setIds]) => (
        key !== UNKNOWN_COSER_ID && setIds.size === 1
      ))
      : [];
    const singletonSetIds = new Set();
    singletonEntries.forEach(([, setIds]) => {
      setIds.forEach((setId) => singletonSetIds.add(setId));
    });

    const items = [...this.coserSets.entries()]
      .filter(([key, setIds]) => (
        !shouldGroupSingletons || key === UNKNOWN_COSER_ID || setIds.size > 1
      ))
      .map(([key, setIds]) => key === UNKNOWN_COSER_ID
        ? this.makeEntityCard('coser', '未署名', setIds, UNKNOWN_COSER_ID)
        : this.makeEntityCard('coser', key, setIds))
      .concat(singletonSetIds.size > 0 ? [{
        id: SINGLETON_COSERS_ID,
        name: '其他',
        coserCount: singletonEntries.length,
        setCount: singletonSetIds.size,
        coverMediaId: this.firstCover(singletonSetIds)
      }] : [])
      .filter((item) => this.matchesEntityQuery(item, query))
      .sort((left, right) => {
        const rank = (item) => (
          item.id === SINGLETON_COSERS_ID ? 0 : item.id === UNKNOWN_COSER_ID ? 1 : 2
        );
        return rank(left) - rank(right) || naturalCompare(left.name, right.name);
      });
    return paginate(items, options);
  }

  listLooks(options = {}) {
    const character = entityName(options.characterId, 'character');
    const lookMap = character ? this.characterLookSets.get(character) : null;
    if (!lookMap) return paginate([], options);

    const items = [...lookMap.entries()]
      .map(([lookId, setIds]) => ({
        id: lookId,
        name: SPECIAL_LOOKS.get(lookId) || entityName(lookId, 'look') || lookId,
        setCount: setIds.size,
        coverMediaId: this.firstCover(setIds)
      }))
      .filter((item) => this.matchesEntityQuery(item, options.query))
      .sort((left, right) => {
        const leftRank = left.id === MIXED_LOOK_ID ? 0 : left.id === UNSPECIFIED_LOOK_ID ? 2 : 1;
        const rightRank = right.id === MIXED_LOOK_ID ? 0 : right.id === UNSPECIFIED_LOOK_ID ? 2 : 1;
        return leftRank - rightRank || naturalCompare(left.name, right.name);
      });
    return paginate(items, options);
  }

  matchingSets(options = {}) {
    let candidates = [...this.sets.values()];
    if (options.kind) candidates = candidates.filter(r => r.kinds.includes(options.kind));
    if (options.type) candidates = candidates.filter(r => r.type === options.type);
    if (options.theme) candidates = candidates.filter(r => r.themes.includes(options.theme));
    const character = entityName(options.characterId, 'character');
    const isSingletonGroup = options.coserId === SINGLETON_COSERS_ID;
    const coser = options.coserId === UNKNOWN_COSER_ID
      ? UNKNOWN_COSER_ID
      : entityName(options.coserId, 'coser');

    if (character) {
      const ids = this.characterSets.get(character) || new Set();
      candidates = candidates.filter((record) => ids.has(record.id));
    }
    if (options.lookId) {
      if (!character) return [];
      const ids = this.characterLookSets.get(character)?.get(options.lookId) || new Set();
      candidates = candidates.filter((record) => ids.has(record.id));
    }
    if (isSingletonGroup) {
      const ids = new Set();
      this.coserSets.forEach((setIds, key) => {
        if (key !== UNKNOWN_COSER_ID && setIds.size === 1) {
          setIds.forEach((setId) => ids.add(setId));
        }
      });
      candidates = candidates.filter((record) => ids.has(record.id));
    } else if (coser) {
      const ids = this.coserSets.get(coser) || new Set();
      candidates = candidates.filter((record) => ids.has(record.id));
    }

    if (this.personData && options.coserId) {
      let ids;
      if (isSingletonGroup) {
        ids = new Set();
        for (const g of this.personGroups().values()) if (!this.isPersonLiked(g.id) && g.id !== UNKNOWN_COSER_ID && g.setIds.size === 1) for (const id of g.setIds) ids.add(id);
      } else {
        const group = this.personGroups().get(options.coserId) || [...this.personGroups().values()].find(g => g.name === coser || g.aliases.has(coser));
        ids = group?.setIds || new Set();
      }
      // Reapply physical/type/character filters while replacing the old name-based person filter.
      candidates = this.matchingSets({ ...options, coserId: null, query: '' }).filter(r => ids.has(r.id));
    }
    const query = typeof options.query === 'string' ? options.query.trim().toLocaleLowerCase() : '';
    return candidates.filter((record) => !query || record.searchText.includes(query));
  }

  orderedSets(options = {}, candidates = this.matchingSets(options)) {
    const direction = options.sortDirection === 'desc' ? -1 : 1;
    if (options.sortBy === 'firstIntakeAt') {
      const dates = this.firstIntakeDates;
      return candidates.filter(record => dates?.has(record.id)).sort((a, b) =>
        direction * (dates.get(a.id) - dates.get(b.id)) || compareSetTitles(a, b)
      );
    }
    if (options.sortBy === 'intakeAt' || options.sortBy === 'mediaDate') {
      const dateFor = options.sortBy === 'mediaDate'
        ? record => record.mediaDate || 0
        : record => this.firstIntakeDates?.get(record.id) || 0;
      return candidates.sort((a, b) => {
        const aDate = dateFor(a);
        const bDate = dateFor(b);
        const aHasDate = aDate > 0;
        const bHasDate = bDate > 0;
        if (aHasDate !== bHasDate) return aHasDate ? -1 : 1;
        return direction * (aDate - bDate) || compareSetTitles(a, b);
      });
    }
    return candidates.sort((left, right) => {
      const primary = options.sortBy === 'imageCount' ? left.imageCount - right.imageCount
        : options.sortBy === 'lastModified' ? (left.lastModified || 0) - (right.lastModified || 0)
        : naturalCompare(left.displayName, right.displayName);
      return direction * (primary || compareSetTitles(left, right));
    });
  }

  displayedSets(options) {
    // The cache is scoped to the current index and person data; pagination isn't part of the key.
    const query = typeof options.query === 'string' ? options.query.trim().toLocaleLowerCase() : '';
    const filters = [options.kind, options.type, options.theme, options.characterId, options.lookId, options.coserId];
    const recent = options.viewKind === 'recent';
    const keyParts = recent ? ['recent', query] : [query, ...filters, options.sortBy, options.sortDirection];
    const key = keyParts.every(value => value == null || typeof value === 'string')
      ? JSON.stringify(keyParts)
      : null;
    let records = this.setListCache.get(key);
    if (records) {
      this.setListCache.delete(key);
    } else if (recent && query) {
      records = this.displayedSets({ viewKind: 'recent' }).filter(record => record.searchText.includes(query));
    } else if (recent) {
      records = this.orderedSets(RECENT_COS_SORT).slice(0, RECENT_SET_LIMIT);
    } else {
      records = this.orderedSets(options);
    }
    if (key !== null) {
      this.setListCache.set(key, records);
      if (this.setListCache.size > SET_LIST_CACHE_LIMIT) {
        this.setListCache.delete(this.setListCache.keys().next().value);
      }
    }

    return records;
  }

  listSets(options = {}) {
    const page = paginate(this.displayedSets(options), options);
    page.items = page.items.map(record => this.toSetDto(record));
    return page;
  }

  listSetIds(options = {}) {
    // Navigation skips unavailable sets; return anchors use the complete displayed order.
    const records = options.viewKind === 'recent'
      ? this.displayedSets(options)
      : this.orderedSets(options, this.matchingNavigationSets(options));
    return records.filter(record => options.includeUnavailable === true
      || record.status === 'online' && record.imageCount > 0).map(record => record.id);
  }

  matchingNavigationSets(options = {}) {
    const classification = ['characters', 'cosers', 'looks'].includes(options.viewKind);
    let allowedIds = null;
    if (classification && options.query?.trim()) {
      const all = { ...options, limit: Number.MAX_SAFE_INTEGER, offset: 0 };
      let entities;
      let index;
      if (options.viewKind === 'characters') {
        entities = this.listCharacters(all).items;
        index = this.characterSets;
      } else if (options.viewKind === 'cosers') {
        entities = this.listCosers(all).items;
        index = this.coserSets;
      } else {
        entities = this.listLooks(all).items;
        index = this.characterLookSets.get(entityName(options.characterId, 'character'));
      }
      allowedIds = new Set();
      for (const item of entities) {
        const key = options.viewKind === 'looks' || item.id === UNKNOWN_COSER_ID
          ? item.id : entityName(item.id, options.viewKind === 'characters' ? 'character' : 'coser');
        const ids = options.viewKind === 'cosers' && this.personData ? this.personGroups().get(item.id)?.setIds : index?.get(key);
        for (const id of ids || []) allowedIds.add(id);
      }
    }
    return this.matchingSets({ ...options, query: classification ? '' : options.query })
      .filter(record => !allowedIds || allowedIds.has(record.id));
  }

  listRandomSetIds(options = {}) {
    if (options.viewKind === 'recent') return this.listSetIds({ ...options, includeUnavailable: false }).sort();
    return this.matchingNavigationSets(options)
      .filter(record => record.status === 'online' && record.imageCount > 0)
      .map(record => record.id)
      .sort();
  }

  makeEntityCard(kind, name, setIds, explicitId = null) {
    return {
      id: explicitId || makeEntityId(kind, name),
      name,
      setCount: setIds.size,
      coverMediaId: this.firstCover(setIds)
    };
  }

  firstCover(setIds) {
    for (const setId of setIds) {
      const coverMediaId = this.sets.get(setId)?.coverMediaId;
      if (coverMediaId) return coverMediaId;
    }
    return null;
  }

  matchesEntityQuery(item, query) {
    if (typeof query !== 'string' || !query.trim()) return true;
    return item.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  }

  getSet(setId, locationId) {
    const record = this.sets.get(setId);
    return record ? this.toSetDto(record, this.getLocation(setId, locationId)) : null;
  }

  toSetDto(record, location = this.getLocation(record.id)) {
    return {
      id: record.id,
      displayName: record.displayName,
      originalName: record.originalName,
      kinds: [...record.kinds],
      cosers: [...record.cosers],
      characters: [...record.characters],
      looks: [...record.looks],
      works: [...record.works],
      themes: [...record.themes],
      type: record.type,
      locations: record.locations.map(toLocationDto),
      locationId: location?.locationId || null,
      imageCount: location?.media.length ?? record.imageCount,
      lastModified: record.lastModified || 0,
      mediaDate: record.mediaDate || null,
      firstIntakeAt: this.firstIntakeDates?.get(record.id) ?? null,
      coverMediaId: location ? location.media[0]?.id || null : record.coverMediaId,
      status: location?.status || record.status
    };
  }

  listSetMedia(setId, options = {}) {
    const record = this.sets.get(setId);
    if (!record) return paginate([], options);
    const items = record.media.map((item) => ({
      id: item.id,
      name: item.name,
      rootId: item.rootId,
      relativePath: item.relativePath
    }));
    return paginate(items, options);
  }

  resolveMediaPath(mediaId) {
    return this.mediaPaths.get(mediaId) || null;
  }

  getFacets() {
    const records = [...this.sets.values()];
    return { types: uniqueStrings(records.map(r => r.type)).sort(naturalCompare),
      themes: uniqueStrings(records.flatMap(r => r.themes)).sort(naturalCompare) };
  }

  getSummary() {
    return { setCount: this.sets.size, characterCount: this.characterSets.size,
      coserCount: this.coserSets.size - (this.coserSets.has(UNKNOWN_COSER_ID) ? 1 : 0),
      coserCategoryCount: this.coserSets.size, lookCount: this.countDistinctLooks(),
      imageCount: [...this.sets.values()].reduce((n,r) => n + r.imageCount, 0), errorCount: this.errors.length };
  }

  getErrors() {
    return this.errors.map((error) => ({ ...error }));
  }
}

module.exports = {
  CosCatalogService,
  MIXED_LOOK_ID,
  UNSPECIFIED_LOOK_ID,
  UNKNOWN_COSER_ID,
  SINGLETON_COSERS_ID,
  DEFAULT_PAGE_SIZE
};
