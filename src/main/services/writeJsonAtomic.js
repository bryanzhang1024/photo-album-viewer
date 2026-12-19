const path = require('path');

let atomicWriteSeq = 0;

async function writeJsonAtomic(fsApi, filePath, value, { pretty = true } = {}) {
  await fsApi.mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.${++atomicWriteSeq}.tmp`;
  try {
    await fsApi.writeFile(temporaryPath, JSON.stringify(value, null, pretty ? 2 : 0), 'utf8');
    await fsApi.rename(temporaryPath, filePath);
  } catch (error) {
    await fsApi.unlink?.(temporaryPath).catch(() => {});
    throw error;
  }
}

module.exports = { writeJsonAtomic };
