/** @jest-environment node */
const fs = require('fs');
const { setupMainProcess } = require('../helpers/mainProcessHarness');

const channel = 'copy-paths-to-clipboard';
const originalRoots = process.env.PAV_TEST_APPROVED_ROOTS;
const fileStat = { isFile: () => true, isDirectory: () => false };
const dirStat = { isFile: () => false, isDirectory: () => true };

beforeEach(() => {
  process.env.PAV_TEST_APPROVED_ROOTS = '/photos';
  jest.spyOn(fs.promises, 'stat').mockResolvedValue(fileStat);
  jest.spyOn(fs.promises, 'access').mockResolvedValue();
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  if (originalRoots === undefined) delete process.env.PAV_TEST_APPROVED_ROOTS;
  else process.env.PAV_TEST_APPROVED_ROOTS = originalRoots;
  jest.restoreAllMocks();
  jest.resetModules();
});

test.each([
  [['/photos/中文 图片.png'], ['/photos/中文 图片.png']],
  [['/photos/notes.txt'], ['/photos/notes.txt']],
  [['/photos/a&b".jpg', '/photos/album/.', '/photos/./a&b".jpg'], ['/photos/a&b".jpg', '/photos/album']]
])('copies raw normalized paths in order: %j', async (input, paths) => {
  const { electron } = setupMainProcess();
  fs.promises.stat.mockImplementation(async target => target === '/photos/album' ? dirStat : fileStat);
  await expect(electron.ipcMain.invoke(channel, input)).resolves.toEqual({
    success: true, count: paths.length, paths
  });
  expect(electron.clipboard.writeText).toHaveBeenCalledTimes(1);
  expect(electron.clipboard.writeText).toHaveBeenCalledWith(paths.join('\n'));
  expect(electron.clipboard.clear).not.toHaveBeenCalled();
});

test.each([
  [null], [[]], [['relative.jpg']], [['/outside/a.jpg']], [['/photos/gone.jpg']]
])('rejects invalid paths without writing: %j', async input => {
  const { electron } = setupMainProcess();
  fs.promises.stat.mockImplementation(async target => {
    if (target === '/photos/gone.jpg') throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return fileStat;
  });
  expect((await electron.ipcMain.invoke(channel, input)).success).toBe(false);
  expect(electron.clipboard.writeText).not.toHaveBeenCalled();
  expect(electron.clipboard.clear).not.toHaveBeenCalled();
});

test.each([channel, 'copy-images-to-clipboard'])('an older path request cannot overwrite a newer %s request', async latestChannel => {
  const { electron } = setupMainProcess();
  let enter;
  let release;
  const entered = new Promise(resolve => { enter = resolve; });
  const paused = new Promise(resolve => { release = resolve; });
  fs.promises.stat.mockImplementation(async target => {
    if (target === '/photos/old.png') {
      enter();
      await paused;
    }
    return fileStat;
  });
  const old = electron.ipcMain.invoke(channel, ['/photos/old.png']);
  // Surface a missing handler instead of waiting indefinitely for stat.
  await Promise.race([entered, old]);
  const latest = await electron.ipcMain.invoke(latestChannel, ['/photos/new.png']);
  release();
  expect(latest.success).toBe(true);
  expect((await old).success).toBe(false);
  expect(electron.clipboard.writeText.mock.calls).toEqual(
    latestChannel === channel ? [['/photos/new.png']] : []
  );
});
