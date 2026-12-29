const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { findUniqueLongestSourceRoot, getPortableRelativePath } = require('../../common/path-codec');
const { normalizePinnedTarget, pinnedTargetKey } = require('../../common/pinned-target');
const { writeJsonAtomic } = require('./writeJsonAtomic');

const SCHEMA_VERSION = 1;
const UNAVAILABLE = '位置未连接，可重新定位或移除常驻。';

function cleanLabelHint(hint) {
  return {
    title: typeof hint?.title === 'string' ? hint.title.slice(0, 240) : '',
    path: typeof hint?.path === 'string' ? hint.path.slice(0, 4096) : ''
  };
}

class PinnedEntriesService {
  constructor({ filePath, sourceRoots, fsApi = fs.promises, publish = () => {} }) {
    this.filePath = filePath;
    this.sourceRoots = sourceRoots;
    this.fs = fsApi;
    this.publish = publish;
    this.tail = Promise.resolve();
    this.document = null;
  }

  async load() {
    if (this.document) return this.document;
    let document;
    try {
      document = JSON.parse(await this.fs.readFile(this.filePath, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      document = { schemaVersion: SCHEMA_VERSION, revision: 0, entries: [] };
    }
    if (document?.schemaVersion !== SCHEMA_VERSION || !Number.isSafeInteger(document.revision)
      || document.revision < 0 || !Array.isArray(document.entries)) throw new Error('无法读取常驻入口文件');
    const ids = new Set();
    const targets = new Set();
    const entries = document.entries.map(entry => {
      const target = normalizePinnedTarget(entry?.target);
      const key = pinnedTargetKey(target);
      if (!target || typeof entry.id !== 'string' || !entry.id || ids.has(entry.id) || targets.has(key)) {
        throw new Error('常驻入口文件包含无效条目');
      }
      ids.add(entry.id);
      targets.add(key);
      return { id: entry.id, target, labelHint: cleanLabelHint(entry.labelHint) };
    });
    this.document = { schemaVersion: SCHEMA_VERSION, revision: document.revision, entries };
    return this.document;
  }

  enqueue(operation) {
    const result = this.tail.then(operation);
    this.tail = result.catch(() => {});
    return result;
  }

  async folderPath(target) {
    try {
      const { sourceId, relativePath, sourceGeneration } = target;
      const { source, absolutePath } = await this.sourceRoots.resolveNavigationTarget({
        sourceId, relativePath, viewMode: 'browse', initialMediaRelativePath: null
      });
      if (source.sourceGeneration !== sourceGeneration) return null;
      const [root, directory, stat] = await Promise.all([
        this.fs.realpath(source.rootPath), this.fs.realpath(absolutePath), this.fs.stat(absolutePath)
      ]);
      if (!stat.isDirectory() || getPortableRelativePath(root, directory) === null) return null;
      const currentSource = await this.sourceRoots.getSourceRoot(sourceId);
      return currentSource?.sourceGeneration === sourceGeneration ? absolutePath : null;
    } catch (_) {
      return null;
    }
  }

  async snapshot(document) {
    const entries = await Promise.all(document.entries.map(async entry => {
      const { target, labelHint } = entry;
      const folder = target.kind === 'folder';
      const absolutePath = folder ? await this.folderPath(target) : null;
      return {
        id: entry.id, target: { ...target }, labelHint: { ...labelHint },
        available: !folder || Boolean(absolutePath), absolutePath
      };
    }));
    return { revision: document.revision, entries };
  }

  list() {
    return this.enqueue(async () => this.snapshot(await this.load()));
  }

  async relinkTarget(absolutePath) {
    const match = findUniqueLongestSourceRoot(await this.sourceRoots.listSourceRoots(), absolutePath);
    if (match.status !== 'resolved') throw new Error('请选择已注册的照片来源下的文件夹');
    const { source, relativePath } = match;
    return normalizePinnedTarget({
      kind: 'folder', sourceId: source.sourceId, sourceGeneration: source.sourceGeneration, relativePath
    });
  }

  async makeEntry(id, input, hint) {
    const target = normalizePinnedTarget(input);
    if (!target) throw new Error('此位置不支持设为常驻');
    let labelHint = cleanLabelHint(hint);
    if (target.kind === 'folder') {
      const absolutePath = await this.folderPath(target);
      if (!absolutePath) throw new Error(UNAVAILABLE);
      labelHint = { title: path.basename(absolutePath) || absolutePath, path: absolutePath };
    }
    return { id, target, labelHint };
  }

  mutate(request) {
    return this.enqueue(async () => {
      const document = await this.load();
      if (request?.revision !== document.revision) {
        return { ok: false, error: '常驻入口已在另一窗口更新，请重试。', snapshot: await this.snapshot(document) };
      }
      const { action, id, target, labelHint, ids, absolutePath } = request;
      const entries = document.entries;
      const byId = new Map(entries.map(entry => [entry.id, entry]));
      const key = pinnedTargetKey(target);
      let next;
      switch (action) {
        case 'add':
          if (key && entries.some(entry => pinnedTargetKey(entry.target) === key)) break;
          next = [...entries, await this.makeEntry(crypto.randomUUID(), target, labelHint)];
          break;
        case 'remove':
          if (byId.has(id)) next = entries.filter(entry => entry.id !== id);
          break;
        case 'reorder':
          if (!Array.isArray(ids) || ids.length !== entries.length || new Set(ids).size !== entries.length
            || ids.some(entryId => !byId.has(entryId))) throw new Error('常驻入口顺序无效');
          if (ids.some((entryId, index) => entryId !== entries[index].id)) next = ids.map(entryId => byId.get(entryId));
          break;
        case 'relink': {
          if (byId.get(id)?.target.kind !== 'folder') throw new Error('仅支持重新定位文件夹');
          const entry = await this.makeEntry(id, await this.relinkTarget(absolutePath));
          const nextKey = pinnedTargetKey(entry.target);
          if (entries.some(item => item.id !== id && pinnedTargetKey(item.target) === nextKey)) {
            throw new Error('该位置已是常驻入口');
          }
          next = entries.map(item => item.id === id ? entry : item);
          break;
        }
        default:
          throw new Error('未知的常驻入口操作');
      }
      if (!next) return { ok: true, snapshot: await this.snapshot(document) };
      const updated = { ...document, revision: document.revision + 1, entries: next };
      await writeJsonAtomic(this.fs, this.filePath, updated);
      this.document = updated;
      const snapshot = await this.snapshot(updated);
      this.publish(snapshot);
      return { ok: true, snapshot };
    });
  }
}

module.exports = { PinnedEntriesService };
