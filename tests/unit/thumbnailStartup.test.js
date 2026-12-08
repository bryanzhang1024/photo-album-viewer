/** @jest-environment node */

const fs = require('fs/promises');
const fsCallbacks = require('fs');
const os = require('os');
const path = require('path');
const { setupMainProcess } = require('../helpers/mainProcessHarness');

jest.mock('sharp', () => jest.fn());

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
