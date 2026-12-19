const fs = require('fs');
const { writeJsonAtomic } = require('./writeJsonAtomic');

const PREFIX = 'character:';

function characterNameFromId(id) {
  if (typeof id !== 'string' || !id.startsWith(PREFIX) || id.includes('\0')) return null;
  const name = id.slice(PREFIX.length);
  return name && name === name.trim() ? name : null;
}

class CosCharacterPreferencesService {
  constructor({ configPath, fs: fsApi = fs.promises }) {
    this.fs = fsApi;
    this.configPath = configPath;
    this.queue = Promise.resolve();
    this.pinnedIds = [];
    this.error = null;
    this.revision = 0;
    this.loaded = false;
  }

  initialize() {
    return this.initialization ?? this.reload();
  }

  enqueueWrite(write) {
    const result = this.queue.then(write);
    this.queue = result.catch(() => {});
    return result;
  }

  reload() {
    const result = this.enqueueWrite(async () => {
      let pinnedIds;
      try {
        const value = JSON.parse(await this.fs.readFile(this.configPath, 'utf8'));
        if (value?.version !== 1 || !Array.isArray(value.pinnedIds)
          || !value.pinnedIds.every(characterNameFromId)) {
          throw new Error('不支持的角色置顶格式或无效的角色标识');
        }
        pinnedIds = [...new Set(value.pinnedIds)];
      } catch (error) {
        if (error.code !== 'ENOENT') {
          this.error = `角色置顶未能读取，原文件已保留：${error.message}`;
          return this.getData();
        }
        pinnedIds = [];
      }
      this.pinnedIds = pinnedIds;
      this.loaded = true;
      this.error = null;
      this.revision += 1;
      return this.getData();
    });
    this.initialization ??= result;
    return result;
  }

  async setPinned(characterId, pinned) {
    await this.initialize();
    return this.enqueueWrite(async () => {
      if (this.error) throw new Error(this.error);
      if (!characterNameFromId(characterId) || typeof pinned !== 'boolean') throw new Error('无效的角色置顶操作');
      if (this.pinnedIds.includes(characterId) === pinned) return this.getData();
      const pinnedIds = pinned ? [...this.pinnedIds, characterId] : this.pinnedIds.filter(id => id !== characterId);
      await writeJsonAtomic(this.fs, this.configPath, { version: 1, pinnedIds });
      this.pinnedIds = pinnedIds;
      this.revision += 1;
      return this.getData();
    });
  }

  getData() {
    return { pinnedIds: [...this.pinnedIds], error: this.error, revision: this.revision, loaded: this.loaded };
  }
}

module.exports = { CosCharacterPreferencesService, characterNameFromId };
