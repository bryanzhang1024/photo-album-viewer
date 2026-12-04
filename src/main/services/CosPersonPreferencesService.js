const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/** Personal likes are writable; the curator's identity/source files are strictly read-only. */
class CosPersonPreferencesService {
  constructor({ configPath, metadataDir, requireReceipt = false, fs: fsApi = fs.promises }) {
    this.fs = fsApi;
    this.configPath = configPath;
    this.metadataDir = metadataDir;
    this.requireReceipt = requireReceipt;
    this.preferences = { version: 1, people: {}, imported: false };
    this.metadata = null;
    this.queue = Promise.resolve();
    this.error = null;
    this.personalError = null;
  }

  initialize() {
    this.initialization ??= this.reloadMetadata();
    return this.initialization;
  }

  async loadPreferences() {
    try {
      const value = JSON.parse(await this.fs.readFile(this.configPath, 'utf8'));
      if (value.version !== 1 || !value.people || typeof value.people !== 'object' || Array.isArray(value.people)) throw new Error('不支持的人物偏好格式');
      this.preferences = value;
    } catch (e) {
      if (e.code !== 'ENOENT') this.personalError = `人物喜欢未能读取，原文件已保留：${e.message}`;
    }
  }

  enqueueWrite(write) {
    const result = this.queue.then(write);
    this.queue = result.catch(() => {});
    return result;
  }

  validate(identity, order) {
    if (identity?.schema !== 'cos-identity-mapping/1' || !Array.isArray(identity.people) || !Array.isArray(identity.automatic_matches)) throw new Error('不支持的人物资料格式');
    if (order?.schema !== 'cos-person-source-order/1' || !Array.isArray(order.sets) || !Array.isArray(order.sources)) throw new Error('不支持的来源顺序格式');
    const people = new Map();
    for (const p of identity.people) {
      if (typeof p.person_id !== 'string' || !p.canonical_name) throw new Error('人物资料缺少标识');
      if (people.has(p.person_id) && people.get(p.person_id) !== p.canonical_name) throw new Error('同一人物标识有矛盾定义');
      people.set(p.person_id, p.canonical_name);
    }
    const sets = new Set();
    for (const row of order.sets) {
      if (!row.id || sets.has(row.id)) throw new Error('套图标识缺失或重复');
      sets.add(row.id); // Multiple person_ids are legitimate co-credits, never a conflict.
    }
  }

  async reloadMetadata() {
    await (this.preferencesLoaded ??= this.loadPreferences());
    try {
      const receiptPath = path.join(this.metadataDir, '发布回执.json');
      const before = this.requireReceipt ? await this.fs.readFile(receiptPath, 'utf8') : null;
      const [rawIdentity, rawOrder] = await Promise.all([
        this.fs.readFile(path.join(this.metadataDir, '人物身份.json'), 'utf8'),
        this.fs.readFile(path.join(this.metadataDir, '套图顺序.json'), 'utf8')
      ]);
      let publication = null;
      if (before) {
        publication = JSON.parse(before);
        if (publication.schema !== 'cos-library-data-publication/1' || !publication.release_id) throw new Error('不支持的资料发布回执');
        for (const [name, raw] of [['人物身份.json', rawIdentity], ['套图顺序.json', rawOrder]]) {
          const expected = publication.files?.find(f => f.name === name)?.published_sha256;
          if (crypto.createHash('sha256').update(raw).digest('hex') !== expected) throw new Error('资料哈希与发布回执不符，请刷新重试');
        }
        if (await this.fs.readFile(receiptPath, 'utf8') !== before) throw new Error('资料发布正在切换，请刷新重试');
      }
      const identity = JSON.parse(rawIdentity), order = JSON.parse(rawOrder);
      this.validate(identity, order);
      const revision = crypto.createHash('sha256').update(rawIdentity).update(rawOrder).digest('hex');
      this.metadata = { identity, order, releaseId: publication?.release_id || null, fileHashes: publication?.files?.map(f => ({ name: f.name, sha256: f.published_sha256 })) || [], revision, readAt: new Date().toISOString() };
      this.error = null;
      if (!this.preferences.imported && !this.personalError) {
        await this.enqueueWrite(async () => {
          // An earlier import or explicit like may have committed while this waited.
          if (this.preferences.imported) return;
          const people = { ...this.preferences.people };
          for (const person of identity.people) {
            if (person.liked === true && !Object.hasOwn(people, person.person_id)) {
              people[person.person_id] = { liked: true, updatedAt: new Date().toISOString() };
            }
          }
          const next = { ...this.preferences, imported: true, importedFrom: revision, people };
          await this.save(next);
          this.preferences = next;
        });
      }
    } catch (e) {
      this.error = e.message;
    }
  }

  importFallback(snapshot) {
    if (this.metadata || !snapshot) return;
    try { this.validate(snapshot.identity, snapshot.order); this.metadata = snapshot; } catch (_) { /* Ignore an invalid derived cache; keep personal preferences. */ }
  }

  async save(value) {
    await this.fs.mkdir(path.dirname(this.configPath), { recursive: true });
    const temporary = `${this.configPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
      await this.fs.writeFile(temporary, JSON.stringify(value, null, 2), 'utf8');
      await this.fs.rename(temporary, this.configPath);
    } catch (e) {
      await this.fs.unlink(temporary).catch(() => {});
      throw e;
    }
  }

  async setLiked(personId, liked) {
    // Initialize outside the queue: the first metadata load can enqueue an import.
    await this.initialize();
    return this.enqueueWrite(async () => {
      if (this.personalError) throw new Error(this.personalError);
      if (typeof personId !== 'string' || !/^(person|coser):.+/.test(personId) || typeof liked !== 'boolean') throw new Error('无效的人物喜欢操作');
      const next = { ...this.preferences, people: { ...this.preferences.people, [personId]: { liked, updatedAt: new Date().toISOString() } } };
      await this.save(next);
      this.preferences = next;
      return this.getData();
    });
  }

  getData() {
    return { ...(this.metadata || {}), likedIds: Object.entries(this.preferences.people).filter(([, p]) => p?.liked === true).map(([id]) => id), error: this.personalError || this.error, metadataError: this.error };
  }
}
module.exports = { CosPersonPreferencesService };
