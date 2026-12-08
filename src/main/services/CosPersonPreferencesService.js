const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MATCH_STATUSES = new Set(['confirmed', 'partially_confirmed', 'unresolved', 'rejected']);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string' && value.trim() !== '' && value === value.trim() && !value.includes('\0');
const isPersonId = value => isText(value) && value.startsWith('person:') && isText(value.slice('person:'.length));

/** Personal likes are writable; the curator's identity/source files are strictly read-only. */
class CosPersonPreferencesService {
  constructor({ configPath, metadataDir, fs: fsApi = fs.promises }) {
    this.fs = fsApi;
    this.configPath = configPath;
    this.metadataDir = metadataDir;
    this.preferences = { version: 1, people: {}, imported: false };
    this.metadata = null;
    this.queue = Promise.resolve();
    this.reloading = Promise.resolve();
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
      if (value?.version !== 1 || !isObject(value.people)
        || Object.values(value.people).some(person => !isObject(person) || typeof person.liked !== 'boolean')) {
        throw new Error('不支持的人物置顶格式');
      }
      this.preferences = value;
      this.personalError = null;
    } catch (error) {
      if (error.code === 'ENOENT') {
        this.preferences = { version: 1, people: {}, imported: false };
        this.personalError = null;
      } else {
        this.personalError = `人物置顶未能读取，原文件已保留：${error.message}`;
      }
    }
  }

  enqueueWrite(write) {
    const result = this.queue.then(write);
    this.queue = result.catch(() => {});
    return result;
  }

  validate(identity) {
    if (identity?.schema !== 'cos-identity-mapping/1' || !Array.isArray(identity.people)
      || !Array.isArray(identity.automatic_matches)) throw new Error('不支持的人物资料格式');
    const people = new Map();
    const names = new Set();
    for (const person of identity.people) {
      if (!isObject(person) || !isPersonId(person.person_id) || !isText(person.canonical_name)
        || (Object.hasOwn(person, 'liked') && typeof person.liked !== 'boolean')) {
        throw new Error('人物资料含无效的人物标识、姓名或置顶状态');
      }
      if (people.has(person.person_id) || names.has(person.canonical_name)) {
        throw new Error('人物资料含重复或矛盾的人物定义');
      }
      people.set(person.person_id, person.canonical_name);
      names.add(person.canonical_name);
    }

    const aliases = new Set();
    for (const match of identity.automatic_matches) {
      if (!isObject(match) || !isText(match.set_id) || !isText(match.original_alias)
        || !isText(match.canonical_name) || !MATCH_STATUSES.has(match.status)
        || (match.person_id !== null && (!isPersonId(match.person_id)
          || people.get(match.person_id) !== match.canonical_name))) {
        throw new Error('人物资料含无效的套图署名匹配');
      }
      const key = `${match.set_id}\0${match.original_alias}`;
      if (match.status !== 'confirmed') continue;
      if (aliases.has(key)) throw new Error('同一套图的署名有多个确认匹配');
      aliases.add(key);
    }
  }

  reloadMetadata() {
    const next = this.reloading.then(() => this.reloadOnce());
    this.reloading = next.catch(() => {});
    return next;
  }

  async reloadOnce() {
    let metadata = null;
    let metadataError = null;
    try {
      const rawIdentity = await this.fs.readFile(path.join(this.metadataDir, '人物身份.json'), 'utf8');
      const identity = JSON.parse(rawIdentity);
      this.validate(identity);
      metadata = {
        identity,
        revision: crypto.createHash('sha256').update(rawIdentity).digest('hex'),
        readAt: new Date().toISOString()
      };
    } catch (error) {
      if (error.code !== 'ENOENT') metadataError = error.message;
    }
    this.metadata = metadata;
    this.error = metadataError;

    await this.enqueueWrite(async () => {
      // Re-read behind pending writes so a retry cannot restore an older in-memory snapshot.
      await this.loadPreferences();
      if (!metadata || this.preferences.imported || this.personalError) return;
      const people = { ...this.preferences.people };
      for (const person of metadata.identity.people) {
        if (person.liked === true && !Object.hasOwn(people, person.person_id)) {
          people[person.person_id] = { liked: true, updatedAt: new Date().toISOString() };
        }
      }
      const next = { ...this.preferences, imported: true, importedFrom: metadata.revision, people };
      try {
        await this.save(next);
        this.preferences = next;
      } catch (error) {
        this.personalError = `人物置顶未能写入：${error.message}`;
      }
    });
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
    return { ...(this.metadata || {}), likedIds: Object.entries(this.preferences.people).filter(([, p]) => p?.liked === true).map(([id]) => id), error: this.personalError || this.error, metadataError: this.error, personalError: this.personalError };
  }
}
module.exports = { CosPersonPreferencesService };
