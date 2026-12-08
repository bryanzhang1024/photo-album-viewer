/** @jest-environment node */

const fs = require('fs/promises');
const fsCallbacks = require('fs');
const os = require('os');
const path = require('path');
const { setupMainProcess } = require('../helpers/mainProcessHarness');

jest.mock('sharp', () => jest.fn());

test.each([
  ['empty', { status: 'ok', count: 0, size: 0 }],
  ['both directories unreadable', { status: 'error', error: 'fixture: permission denied' }],
  ['only preview readable', { status: 'partial', count: 1, size: 7 }],
  ['preview unreadable', { status: 'partial', count: 1, size: 6 }],
  ['entry unreadable', { status: 'partial', count: 1, size: 6 }]
])('cache stats over IPC distinguish %s', async (scenario, expected) => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'pav-thumbnail-stats-'));
  const { electron } = setupMainProcess({
    configureElectron(mock) { mock.app.getPath.mockReturnValue(profile); },
    useRealThumbnailService: true
  });
  const cache = path.join(profile, 'thumbnail-cache');
  const previews = path.join(cache, 'full-preview');
  const unreadableFile = path.join(cache, 'unreadable.webp');
  const denied = Object.assign(new Error('fixture: permission denied'), { code: 'EACCES' });
  try {
    await fs.mkdir(previews, { recursive: true });
    if (scenario !== 'empty') await fs.writeFile(path.join(cache, 'cover.webp'), 'cached');
    if (scenario === 'entry unreadable') await fs.writeFile(unreadableFile, 'not counted');
    if (scenario === 'only preview readable') await fs.writeFile(path.join(previews, 'preview.webp'), 'preview');
    const unreadableDirectories = {
      'both directories unreadable': [cache, previews],
      'only preview readable': [cache],
      'preview unreadable': [previews]
    }[scenario];
    if (unreadableDirectories) {
      const readdir = fs.readdir;
      jest.spyOn(fs, 'readdir').mockImplementation((directory, ...args) => (
        unreadableDirectories.includes(directory) ? Promise.reject(denied) : readdir(directory, ...args)
      ));
    }
    if (scenario === 'entry unreadable') {
      const stat = fs.stat;
      jest.spyOn(fs, 'stat').mockImplementation((file, ...args) => (
        file === unreadableFile ? Promise.reject(denied) : stat(file, ...args)
      ));
    }
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const response = await electron.ipcMain.invoke('get-cache-stats');
    expect(response).toMatchObject({ success: true, thumbnailService: { disk: expected } });
    if (expected.status === 'error') {
      expect(response.thumbnailService.disk).not.toHaveProperty('count');
      expect(response.thumbnailService.disk).not.toHaveProperty('size');
    }
  } finally {
    jest.restoreAllMocks();
    await fs.rm(profile, { recursive: true, force: true });
  }
});

test.each(['file already exists', 'permission denied'])('thumbnail cache can recover without blocking startup: %s', async (failure) => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'pav-thumbnail-startup-'));
  const cachePath = path.join(profile, 'thumbnail-cache');
  const mkdir = fsCallbacks.mkdir;
  let denied = failure === 'permission denied';
  const mkdirSpy = jest.spyOn(fsCallbacks, 'mkdir').mockImplementation((directory, options, callback) => {
    if (directory === cachePath && denied) {
      callback(Object.assign(new Error('fixture: permission denied'), { code: 'EACCES' }));
      return;
    }
    mkdir(directory, options, callback);
  });
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const { electron, startApp } = setupMainProcess({
      configureElectron(mock) { mock.app.getPath.mockReturnValue(profile); },
      useRealThumbnailService: true
    });
    const { createWindow } = require('../../src/main/services/WindowService');
    createWindow.mockReturnValue(new electron.BrowserWindow());
    const { thumbnailService, THUMBNAIL_CACHE_DIR } = require('../../src/main/services/ThumbnailService');
    const image = path.join(profile, 'original.jpg');
    const convertibleImage = path.join(profile, 'original.tiff');
    if (!denied) await fs.writeFile(THUMBNAIL_CACHE_DIR, 'this file blocks mkdir');
    await fs.writeFile(image, 'fixture');
    await fs.writeFile(convertibleImage, 'fixture');
    await fs.writeFile(path.join(profile, 'approved-roots-v3.json'), JSON.stringify({ roots: [profile] }));

    await expect(startApp()).resolves.toBeUndefined();
    expect(createWindow).toHaveBeenCalled();
    expect(thumbnailService.getRuntimeStats().cacheDirectoryDegraded).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('缩略图缓存不可用'), expect.any(String));
    expect(await thumbnailService.generateThumbnail(image)).toBeNull();
    const [, handler] = electron.session.defaultSession.protocol.registerFileProtocol.mock.calls
      .find(([name]) => name === 'local-image-protocol');
    for (const original of [image, convertibleImage]) {
      const request = { url: `local-image-protocol://${encodeURIComponent(original)}` };
      await expect(new Promise(resolve => handler(request, resolve))).resolves.toEqual({ path: original });
    }

    if (!denied) await fs.unlink(THUMBNAIL_CACHE_DIR);
    denied = false;
    expect(await thumbnailService.ensureCacheDir()).toBe(true);
    expect(thumbnailService.getRuntimeStats().cacheDirectoryDegraded).toBe(false);
    expect((await fs.stat(THUMBNAIL_CACHE_DIR)).isDirectory()).toBe(true);
  } finally {
    mkdirSpy.mockRestore();
    warn.mockRestore();
    await fs.rm(profile, { recursive: true, force: true });
  }
});
