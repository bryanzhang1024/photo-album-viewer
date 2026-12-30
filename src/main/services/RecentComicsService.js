const fs = require('fs').promises;
const path = require('path');
const { randomUUID } = require('crypto');
const { setImmediate: yieldTurn } = require('timers/promises');
const { getPortableRelativePath, isPortableRelativePath } = require('../../common/path-codec');
const { IMAGE_EXTENSIONS } = require('./FolderCoverService');
const { writeJsonAtomic } = require('./writeJsonAtomic');

const RECENT_WINDOW = 30 * 24 * 60 * 60 * 1000;
const compareNames = new Intl.Collator(undefined, { numeric: true }).compare;
const identityOf = stats => [String(stats.dev), String(stats.ino), Number(stats.birthtimeMs)];
const identityKey = identity => JSON.stringify(identity);
const within = (root, candidate) => {
  const relative = path.relative(root, candidate);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

function isStaging(name) {
  return name.startsWith('.') || /^(?:__MACOSX|staging|暂存|临时)$/iu.test(name)
    || /\.(?:tmp|partial|download)$/iu.test(name);
}

function hasConsecutivePages(pages) {
  const groups = new Map();
  for (const { name } of pages) {
    const match = path.parse(name).name.match(/^(.*?)(\d+)$/u);
    if (!match) continue;
    const index = Number(match[2]);
    if (!Number.isSafeInteger(index)) continue;
    const numbers = groups.get(match[1]) || new Set();
    if (numbers.has(index - 1) || numbers.has(index + 1)) return true;
    numbers.add(index);
    groups.set(match[1], numbers);
  }
  return false;
}

function isBook(directory, pages, mode) {
  if (pages.length < 2) return false;
  if (mode === 'standard') return true;
  const mixedFolder = /杂图|杂项|截图|壁纸|素材|临时|screenshots?|wallpapers?|misc/iu.test(directory);
  const mixedImage = pages.some(({ name }) => /截图|壁纸|素材|封面|缩略|screenshot|wallpaper|^IMG[_-]|^DSC[_-]|^PXL[_-]|^screen shot/iu.test(name));
  if (mixedFolder || mixedImage) return false;
  return /嵌字|漫画|漫/u.test(directory) || hasConsecutivePages(pages) || pages.length >= 4;
}

function addedPages(previous, pages) {
  if (pages.length > previous.length) return true;
  const names = new Set(previous.map(page => page.name));
  const identities = new Set(previous.map(page => page.identity));
  return pages.some(page => !names.has(page.name) && !identities.has(page.identity));
}

function addToGroup(groups, key, value) {
  const group = groups.get(key);
  if (group) group.push(value);
  else groups.set(key, [value]);
}

async function loadJson(fsApi, filename, valid) {
  let raw;
  try {
    raw = await fsApi.readFile(filename, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  let value;
  try { value = JSON.parse(raw); } catch (_) { return null; }
  if (value?.version !== 1 || !valid(value)) throw new Error('最近漫画数据格式不受支持');
  return value;
}

class RecentComicsService {
  constructor({ userData, sourceRoots, fsApi = fs, onUpdate = () => {}, now = Date.now }) {
    this.fs = fsApi;
    this.sourceRoots = sourceRoots;
    this.now = now;
    this.onUpdate = onUpdate;
    this.statePath = path.join(userData, 'recent-comics-state.json');
    this.cachePath = path.join(userData, 'recent-comics-cache.json');
    this.tail = Promise.resolve();
    this.revision = 0;
    this.indexVersion = 0;
    this.scanRequested = false;
    this.refreshError = false;
    this.dirCache = {};
  }

  initialize() {
    this.initializing ??= this.load().catch(error => {
      this.initializing = null;
      throw error;
    });
    return this.initializing;
  }

  async load() {
    const [state, cache] = await Promise.all([
      loadJson(this.fs, this.statePath, value => Array.isArray(value.ranges) && value.viewed && value.baselines),
      loadJson(this.fs, this.cachePath, value => Array.isArray(value.books) && value.statuses
        && value.books.every(book => typeof book.bookId === 'string' && Array.isArray(book.memberships)
          && book.memberships.every(member => member && typeof member.rangeId === 'string')
          && Array.isArray(book.pages) && book.identity)).catch(() => null)
    ]);
    this.state = state || { version: 1, ranges: [], viewed: {}, baselines: {} };
    this.books = cache?.books || [];
    this.statuses = cache?.statuses || {};
    this.dirCache = cache?.dirCache && typeof cache.dirCache === 'object' ? cache.dirCache : {};
    this.persistedDirCache = JSON.parse(JSON.stringify(this.dirCache));
    // A missing cache cannot tell us which never-opened works were already present.
    // Rebuild that baseline instead of flooding unread; viewed records still reconcile by identity.
    this.rebuilding = new Set(cache?.rebuilding || (!cache ? this.state.ranges.map(range => range.rangeId) : []));
  }

  mutate(operation) {
    const result = this.tail.then(() => this.initialize()).then(operation);
    this.tail = result.catch(() => {});
    return result;
  }

  publish() {
    this.indexVersion += 1;
    this.onUpdate({ indexVersion: this.indexVersion, rangeCount: this.state.ranges.length });
  }

  invalidateSources() {
    this.revision += 1;
    if (this.initializing) this.refresh().catch(() => {});
  }

  async resolveDirectory(target) {
    const { source, absolutePath } = await this.sourceRoots.resolveNavigationTarget({
      sourceId: target.sourceId,
      relativePath: target.relativePath,
      viewMode: 'browse',
      initialMediaRelativePath: null
    });
    if (source.sourceGeneration !== target.sourceGeneration) throw new Error('照片来源已变化，请重新选择位置');
    const realRoot = await this.fs.realpath(source.rootPath);
    const directory = await this.fs.realpath(absolutePath);
    // Do not follow symlinks under a registered root, including aliases that stay within it.
    if (path.relative(realRoot, directory) !== target.relativePath.split('/').join(path.sep)) {
      throw new Error('关注目录不在照片来源内或包含符号链接');
    }
    return { source, directory };
  }

  saveRange(input) {
    return this.mutate(async () => {
      if (!input || !['standard', 'strict'].includes(input.recognitionMode)) throw new Error('请选择识别方式');
      const previous = this.state.ranges.find(range => range.rangeId === input.rangeId)
        || (input.rangeId == null && input.location && this.state.ranges.find(range => range.sourceId === input.location.sourceId
          && range.sourceGeneration === input.location.sourceGeneration && range.relativePath === (input.location.relativePath || '')));
      if (input.rangeId != null && !previous) throw new Error('关注范围已不存在');
      const target = input.location || previous;
      if (!target) throw new Error('请选择关注目录');
      const { source, directory } = input.location ? await this.resolveDirectory(target) : {};
      if (directory && !(await this.fs.lstat(directory)).isDirectory()) throw new Error('请选择文件夹');
      const range = {
        rangeId: previous?.rangeId || randomUUID(),
        sourceId: source?.sourceId || target.sourceId,
        relativePath: target.relativePath,
        sourceGeneration: target.sourceGeneration,
        label: (typeof input.label === 'string' && input.label.trim().slice(0, 120))
          || previous?.label || path.basename(directory) || source.label,
        recognitionMode: input.recognitionMode,
        includeLoosePages: input.includeLoosePages === true,
        groupByFirstLevel: input.groupByFirstLevel === true
      };
      const ranges = previous ? this.state.ranges.map(item => item === previous ? range : item)
        : [...this.state.ranges, range];
      const baselines = { ...this.state.baselines };
      if (previous && ['sourceId', 'relativePath', 'sourceGeneration', 'recognitionMode', 'includeLoosePages']
        .some(key => previous[key] !== range[key])) delete baselines[range.rangeId];
      await this.saveState({ ...this.state, ranges, baselines });
      const scanChanged = !previous || ['sourceId', 'relativePath', 'sourceGeneration', 'recognitionMode', 'includeLoosePages']
        .some(key => previous[key] !== range[key]);
      if (scanChanged) { this.revision += 1; this.refresh().catch(() => {}); }
      this.publish();
      return range;
    });
  }

  saveRanges(inputs) {
    return this.mutate(async () => {
      if (!Array.isArray(inputs)) throw new Error('关注范围格式不正确');
      const next = [];
      const seen = new Set();
      for (const input of inputs) {
        if (!input || !['standard', 'strict'].includes(input.recognitionMode)) throw new Error('请选择识别方式');
        const previous = this.state.ranges.find(range => range.rangeId === input.rangeId);
        const target = input.location || previous;
        if (!target) throw new Error('请选择关注目录');
        const key = `${target.sourceId}:${target.sourceGeneration}:${target.relativePath || ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const resolved = input.location ? await this.resolveDirectory(target) : {};
        const range = {
          rangeId: previous?.rangeId || randomUUID(), sourceId: resolved.source?.sourceId || target.sourceId,
          relativePath: target.relativePath || '', sourceGeneration: target.sourceGeneration,
          label: (typeof input.label === 'string' && input.label.trim().slice(0, 120)) || previous?.label || path.basename(resolved.directory || target.relativePath || '') || resolved.source?.label,
          recognitionMode: input.recognitionMode, includeLoosePages: input.includeLoosePages === true,
          groupByFirstLevel: input.groupByFirstLevel === true
        };
        if (resolved.directory && !(await this.fs.lstat(resolved.directory)).isDirectory()) throw new Error('请选择文件夹');
        next.push(range);
      }
      const previousRanges = this.state.ranges;
      const byId = new Map(next.map(range => [range.rangeId, range]));
      const ranges = next;
      const baselines = { ...this.state.baselines };
      for (const range of previousRanges) if (!byId.has(range.rangeId)) delete baselines[range.rangeId];
      for (const range of next) {
        const previous = previousRanges.find(item => item.rangeId === range.rangeId);
        if (previous && ['sourceId', 'relativePath', 'sourceGeneration', 'recognitionMode', 'includeLoosePages']
          .some(key => previous[key] !== range[key])) delete baselines[range.rangeId];
      }
      const changed = JSON.stringify(previousRanges) !== JSON.stringify(ranges);
      const scanChanged = previousRanges.length !== ranges.length || ranges.some(range => {
        const previous = previousRanges.find(item => item.rangeId === range.rangeId);
        return !previous || ['sourceId', 'relativePath', 'sourceGeneration', 'recognitionMode', 'includeLoosePages']
          .some(key => previous[key] !== range[key]);
      });
      await this.saveState({ ...this.state, ranges, baselines });
      if (!changed) return ranges;
      if (scanChanged) { this.revision += 1; this.refresh().catch(() => {}); }
      this.publish();
      return ranges;
    });
  }

  removeRange(rangeId) {
    return this.mutate(async () => {
      const ranges = this.state.ranges.filter(range => range.rangeId !== rangeId);
      if (ranges.length === this.state.ranges.length) return false;
      const baselines = { ...this.state.baselines };
      delete baselines[rangeId];
      await this.saveState({ ...this.state, ranges, baselines });
      this.revision += 1;
      this.publish();
      this.refresh().catch(() => {});
      return true;
    });
  }

  async saveState(state) {
    await writeJsonAtomic(this.fs, this.statePath, state, { pretty: false });
    this.state = state;
  }

  async query({ mode = 'recent', rangeId, search, offset = 0, limit = 80, indexVersion } = {}) {
    await this.initialize();
    const ranges = this.state.ranges.map(range => ({
      ...range, status: this.statuses[range.rangeId] || 'pending',
      baselined: Boolean(this.state.baselines[range.rangeId])
    }));
    const rangesById = new Map(ranges.map(range => [range.rangeId, range]));
    const cutoff = this.now() - RECENT_WINDOW;
    const terms = typeof search === 'string' ? search.slice(0, 500).toLowerCase().trim().split(/\s+/u) : [];
    let total = 0;
    let unreadCount = 0;
    const results = [];
    for (const book of this.books) {
      const memberships = book.memberships.filter(item => rangesById.has(item.rangeId));
      if (!memberships.length) continue;
      const unread = this.isUnread(book);
      const matching = rangeId ? memberships.filter(item => item.rangeId === rangeId) : memberships;
      if (!matching.length || !terms.every(term => [
        book.title, ...matching.flatMap(item => [item.group, item.relativePath, rangesById.get(item.rangeId).label])
      ].some(text => text.toLowerCase().includes(term)))) continue;
      if ((mode === 'unread' && !unread) || (mode === 'recent' && book.recentAt < cutoff)) continue;
      total += 1;
      if (unread) unreadCount += 1;
      results.push({ book, memberships, matching, unread });
    }
    const start = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
    const count = Number.isSafeInteger(limit) ? Math.max(1, Math.min(200, limit)) : 80;
    const version = this.indexVersion;
    const stale = start > 0 && indexVersion !== version;
    const items = stale ? [] : results.slice(start, start + count).map(({ book, memberships, matching, unread }) => {
      const member = matching.find(item => item.available) || matching[0];
      const group = rangesById.get(member.rangeId).groupByFirstLevel ? member.group : '';
      return {
        bookId: book.bookId,
        title: book.title,
        loose: book.loose,
        unread,
        baseline: !book.attention && !this.state.viewed[book.bookId],
        recentAt: book.recentAt,
        contentVersion: book.contentVersion,
        imageCount: book.pages.length,
        rangeIds: memberships.map(item => item.rangeId),
        sourceId: member.sourceId,
        sourceGeneration: member.sourceGeneration,
        relativePath: member.relativePath,
        available: member.available,
        group,
        cover: member.available ? book.cover : null
      };
    });
    return {
      items, ranges, total, unreadCount, indexVersion: version,
      nextOffset: !stale && start + items.length < results.length ? start + items.length : null,
      stale, refreshing: Boolean(this.scan), refreshError: this.refreshError
    };
  }

  isUnread(book) {
    return book.attention && this.state.viewed[book.bookId]?.viewedVersion !== book.contentVersion;
  }

  markViewed({ bookId, contentVersion } = {}) {
    return this.mutate(async () => {
      const book = this.books.find(item => item.bookId === bookId);
      const activeRanges = new Set(this.state.ranges.map(range => range.rangeId));
      if (!book || book.contentVersion !== contentVersion
        || !book.memberships.some(item => activeRanges.has(item.rangeId))) return false;
      if (this.state.viewed[bookId]?.viewedVersion === contentVersion) return true;
      const viewed = {
        ...this.state.viewed,
        [bookId]: {
          lastViewedAt: this.now(), viewedVersion: contentVersion,
          identity: book.identity, pages: book.pages
        }
      };
      await this.saveState({ ...this.state, viewed });
      this.publish();
      return true;
    });
  }

  async locateBook(bookId) {
    await this.initialize();
    const book = this.books.find(item => item.bookId === bookId);
    const active = new Set(this.state.ranges.map(range => range.rangeId));
    for (const member of book?.memberships || []) {
      if (!member.available || !active.has(member.rangeId)) continue;
      try {
        const { directory } = await this.resolveDirectory(member);
        const stats = await this.fs.lstat(directory, { bigint: true });
        if (stats.isDirectory() && identityKey(identityOf(stats)) === identityKey(book.identity)) return directory;
      } catch (_) { /* Try another authorized membership. */ }
    }
    return null;
  }

  async refresh() {
    await this.initialize();
    if (this.scan) {
      // Identical requests share one scan. Configuration changes request a new generation.
      if (this.scanningRevision !== this.revision) this.scanRequested = true;
      return this.scan;
    }
    if (!this.state.ranges.length && !this.books.length && !Object.keys(this.statuses).length) return;
    this.scan = this.runRefresh();
    try {
      this.publish();
      await this.scan;
    } finally {
      this.scan = null;
      this.publish();
    }
  }

  async runRefresh() {
    try {
      this.refreshError = false;
      do {
        this.scanRequested = false;
        const revision = this.revision;
        this.scanningRevision = revision;
        const scans = [];
        // Commit each completed range so fast directories become visible immediately.
        for (const range of this.state.ranges) {
          if (revision !== this.revision) break;
          scans.push(await this.scanRange(range, () => revision !== this.revision));
          await this.mutate(async () => {
            if (revision === this.revision) await this.commitScans(scans);
          });
          if (revision === this.revision) this.publish();
        }
      } while (this.scanRequested);
    } catch (error) {
      this.refreshError = true;
      throw error;
    }
  }

  async scanRange(range, cancelled) {
    let directory;
    try {
      ({ directory } = await this.resolveDirectory(range));
    } catch (_) {
      return { range, status: 'offline', found: [], protects: () => true };
    }
    const pending = [{ directory, relativePath: '' }];
    const inspected = [];
    const failures = new Set();
    for (let cursor = 0; cursor < pending.length && !cancelled();) {
      const batch = await Promise.all(pending.slice(cursor, cursor + 2).map(node => this.inspectDirectory(node, directory)));
      for (const node of batch) {
        if (node.error) failures.add(node.relativePath);
        else {
          pending.push(...node.children);
          inspected.push(node);
        }
      }
      cursor += batch.length;
      await yieldTurn();
    }

    const ancestors = new Set();
    const flagAncestors = (relative, set) => {
      while (relative) {
        relative = relative.slice(0, Math.max(0, relative.lastIndexOf('/')));
        set.add(relative);
      }
    };
    const uncertain = new Set(failures);
    for (const failure of failures) flagAncestors(failure, uncertain);
    const found = [];
    for (const node of inspected.reverse()) {
      // A failed descendant can hide a deeper work. Don't reclassify its ancestors yet.
      if (uncertain.has(node.relativePath)) continue;
      const book = isBook(path.basename(node.directory), node.pages, range.recognitionMode)
        && !ancestors.has(node.relativePath);
      if (book) flagAncestors(node.relativePath, ancestors);
      const loose = !book && range.includeLoosePages && node.pages.length > 0;
      if (!book && !loose) continue;
      const relativePath = [range.relativePath, node.relativePath].filter(Boolean).join('/');
      const [group = ''] = node.relativePath.includes('/') ? node.relativePath.split('/') : [];
      const cover = node.pages[0];
      found.push({
        canonicalPath: node.directory,
        identity: node.identity,
        title: path.basename(node.directory),
        loose,
        pages: node.pages.map(({ name, identity }) => ({ name, identity })),
        recentAt: node.pages.reduce((latest, page) => Math.max(latest, page.mtimeMs), -Infinity),
        cover: { absolutePath: path.join(node.directory, cover.name), mtimeMs: cover.mtimeMs, size: cover.size },
        member: { rangeId: range.rangeId, sourceId: range.sourceId, sourceGeneration: range.sourceGeneration,
          rangePath: range.relativePath, relativePath, group, available: true }
      });
    }

    return {
      range, found,
      status: failures.has('') ? 'offline' : failures.size ? 'partial' : 'online',
      protects(member) {
        if (member.sourceId !== range.sourceId || member.sourceGeneration !== range.sourceGeneration
          || member.rangePath !== range.relativePath) return failures.size > 0;
        const relative = member.relativePath.slice(range.relativePath ? range.relativePath.length + 1 : 0);
        if (uncertain.has(relative)) return true;
        let prefix = relative;
        while (prefix) {
          prefix = prefix.slice(0, Math.max(0, prefix.lastIndexOf('/')));
          if (failures.has(prefix)) return true;
        }
        return false;
      }
    };
  }

  async inspectDirectory(node, root) {
    try {
      const stats = await this.fs.lstat(node.directory, { bigint: true });
      if (!stats.isDirectory() || !within(root, node.directory)
        || await this.fs.realpath(node.directory) !== node.directory) throw new Error('目录已移动');
      const cacheKey = node.directory;
      const cached = this.dirCache[cacheKey];
      const currentMtime = Number(stats.mtimeMs);
      const currentIdentity = identityKey(identityOf(stats));
      const entries = await this.fs.readdir(node.directory, { withFileTypes: true });
      const entryNames = entries.map(entry => entry.name).filter(name => !isStaging(name) && isPortableRelativePath(name)).sort();
      if (cached && Number(cached.mtimeMs) === currentMtime && cached.identityKey === currentIdentity
        && JSON.stringify(cached.entryNames || []) === JSON.stringify(entryNames)) {
        return { ...node, identity: identityOf(stats), children: cached.children || [], pages: cached.pages || [] };
      }
      const children = [];
      const pages = [];
      for (const entry of entries) {
        if (isStaging(entry.name) || !isPortableRelativePath(entry.name)) continue;
        const absolute = path.join(node.directory, entry.name);
        if (entry.isDirectory()) {
          children.push({ directory: absolute, relativePath: [node.relativePath, entry.name].filter(Boolean).join('/') });
        } else if (entry.isFile() && IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
          const image = await this.fs.lstat(absolute, { bigint: true });
          if (!image.isFile()) throw new Error('图片已移动');
          pages.push({ name: entry.name, identity: identityKey(identityOf(image)),
            mtimeMs: Number(image.mtimeMs), size: Number(image.size) });
          if (pages.length % 32 === 0) await yieldTurn();
        }
      }
      pages.sort((a, b) => compareNames(a.name, b.name));
      this.dirCache[node.directory] = { mtimeMs: Number(stats.mtimeMs), identityKey: identityKey(identityOf(stats)), entryNames, children, pages };
      return { ...node, identity: identityOf(stats), children, pages };
    } catch (_) {
      return { ...node, error: true };
    }
  }

  async commitScans(scans) {
    const ranges = new Map(scans.map(scan => [scan.range.rangeId, scan]));
    const baselines = { ...this.state.baselines };
    const rebuilding = new Set();
    const statuses = {};
    const candidates = new Map();
    for (const scan of scans) {
      const id = scan.range.rangeId;
      statuses[id] = scan.status;
      if (scan.status === 'online') baselines[id] = true;
      else if (this.rebuilding.has(id)) rebuilding.add(id);
      for (const entry of scan.found) {
        const { member, ...book } = entry;
        const previous = candidates.get(book.canonicalPath);
        if (previous) {
          previous.memberships.push(member);
          previous.loose &&= book.loose;
        } else {
          candidates.set(book.canonicalPath, { ...book, memberships: [member] });
        }
      }
    }

    const known = new Map(this.books.map(book => [book.bookId, book]));
    for (const [bookId, record] of Object.entries(this.state.viewed)) {
      if (!known.has(bookId)) known.set(bookId, {
        bookId, identity: record.identity, pages: record.pages, contentVersion: record.viewedVersion
      });
    }
    const oldByIdentity = new Map();
    const newByIdentity = new Map();
    const oldAtPath = new Map();
    for (const book of known.values()) {
      addToGroup(oldByIdentity, identityKey(book.identity), book);
      if (book.canonicalPath) oldAtPath.set(book.canonicalPath, book);
    }
    for (const book of candidates.values()) addToGroup(newByIdentity, identityKey(book.identity), book);

    const claimed = new Set();
    const books = [];
    for (const book of candidates.values()) {
      const key = identityKey(book.identity);
      const exact = oldAtPath.get(book.canonicalPath);
      const matches = oldByIdentity.get(key);
      const previous = exact && identityKey(exact.identity) === key ? exact
        : matches?.length === 1 && newByIdentity.get(key).length === 1 ? matches[0] : null;
      if (previous) {
        claimed.add(previous.bookId);
        const matchedRanges = new Set(book.memberships.map(member => member.rangeId));
        if (previous.canonicalPath === book.canonicalPath) {
          book.memberships.push(...previous.memberships.filter(member =>
            !matchedRanges.has(member.rangeId) && ranges.get(member.rangeId)?.protects(member))
            .map(member => ({ ...member, available: false })));
        }
        const additions = addedPages(previous.pages, book.pages);
        books.push({ ...book, bookId: previous.bookId, attention: Boolean(previous.attention || additions),
          contentVersion: additions ? randomUUID() : previous.contentVersion });
      } else {
        const attention = book.memberships.some(({ rangeId }) => this.state.baselines[rangeId]
          && !this.rebuilding.has(rangeId));
        books.push({ ...book, bookId: randomUUID(), contentVersion: randomUUID(), attention });
      }
    }
    for (const previous of this.books) {
      if (claimed.has(previous.bookId) || candidates.has(previous.canonicalPath)) continue;
      const memberships = previous.memberships.filter(member => ranges.get(member.rangeId)?.protects(member))
        .map(member => ({ ...member, available: false }));
      if (memberships.length) books.push({ ...previous, memberships });
    }
    books.sort((left, right) => right.recentAt - left.recentAt
      || compareNames(left.title, right.title) || left.bookId.localeCompare(right.bookId));
    // Save the inventory before declaring a first scan complete. A crash in between
    // can repeat baselining, but won't turn the historical inventory into new books.
    const nextCache = { version: 1, books, statuses, rebuilding: [...rebuilding], dirCache: this.dirCache };
    const previousCache = { version: 1, books: this.books, statuses: this.statuses, rebuilding: [...this.rebuilding], dirCache: this.persistedDirCache };
    if (JSON.stringify(previousCache) !== JSON.stringify(nextCache)) {
      await writeJsonAtomic(this.fs, this.cachePath, nextCache, { pretty: false });
      this.persistedDirCache = JSON.parse(JSON.stringify(this.dirCache));
    }
    if (Object.keys(baselines).length !== Object.keys(this.state.baselines).length) {
      await this.saveState({ ...this.state, baselines });
    }
    this.books = books;
    this.statuses = statuses;
    this.rebuilding = rebuilding;
  }
}

module.exports = { RecentComicsService, isBook, hasConsecutivePages, identityKey };
