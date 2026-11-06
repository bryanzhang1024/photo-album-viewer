const fs = require('node:fs');
const { SCHEMA, readFirstIntake } = require('../src/common/cosFirstIntake');

function publish(file, entries) {
  const incoming = readFirstIntake({ schema: SCHEMA, entries });
  const lock = `${file}.lock`;
  const temporary = `${lock}/next.json`;
  fs.mkdirSync(lock);
  try {
    let previous = { schema: SCHEMA, entries: [] };
    try {
      previous = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const known = readFirstIntake(previous);
    const additions = entries.filter(({ id }) => {
      if (!known.has(id)) return true;
      if (known.get(id) !== incoming.get(id)) throw new Error(`首次入库日期冲突：${id}`);
      return false;
    });
    const next = [...previous.entries, ...additions];
    if (additions.length) {
      fs.writeFileSync(temporary, JSON.stringify({ schema: SCHEMA, entries: next }, null, 2) + '\n', { flag: 'wx' });
      fs.renameSync(temporary, file);
    }
    return { added: additions.length, total: next.length };
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const [output, verifiedBatch] = process.argv.slice(2);
  if (!output || !verifiedBatch) throw new Error('用法：node scripts/publish-cos-first-intake.cjs 清单路径 已核验批次.json');
  const batch = JSON.parse(fs.readFileSync(verifiedBatch, 'utf8'));
  if (batch.status !== 'OK' || !Array.isArray(batch.entries) || !batch.entries.length
    || batch.newSetCount !== batch.entries.length) throw new Error('批次未成功或新增数量不一致');
  console.log(JSON.stringify(publish(output, batch.entries)));
}

module.exports = { publish };
