/** @jest-environment node */

const fs = require('fs');
const path = require('path');
const CHANNELS = require('../../src/common/ipc-channels');
const { setupMainProcess } = require('../helpers/mainProcessHarness');

describe('trash image IPC', () => {
  beforeEach(() => {
    jest.spyOn(fs.promises, 'stat').mockResolvedValue({
      isFile: () => true
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.resetModules();
  });

  test('moves an existing supported image file to the system trash', async () => {
    const { electron } = setupMainProcess();
    const filePath = '/photos/trip/IMG_0001.jpg';

    const result = await electron.ipcMain.invoke(CHANNELS.TRASH_IMAGE, filePath);

    expect(result).toEqual({ success: true, filePath: path.resolve(filePath) });
    expect(fs.promises.stat).toHaveBeenCalledWith(path.resolve(filePath));
    expect(electron.shell.trashItem).toHaveBeenCalledWith(path.resolve(filePath));
  });

  test('the single-file channel used for batch deletes cleans up only successful trash operations', async () => {
    const { electron } = setupMainProcess();
    const { captureTrashedImageFavorites, removeTrashedImages } = require('../../src/main/services/FavoritesService');
    const moved = '/photos/trip/moved.jpg';
    const failed = '/photos/trip/failed.jpg';
    electron.shell.trashItem.mockResolvedValueOnce().mockRejectedValueOnce(new Error('trash unavailable'));
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
      expect(await electron.ipcMain.invoke(CHANNELS.TRASH_IMAGE, moved)).toMatchObject({ success: true });
      expect(await electron.ipcMain.invoke(CHANNELS.TRASH_IMAGE, failed)).toMatchObject({ success: false });
      expect(removeTrashedImages).toHaveBeenCalledTimes(1);
      expect(captureTrashedImageFavorites).toHaveBeenCalledWith(moved, expect.anything());
      expect(captureTrashedImageFavorites.mock.invocationCallOrder[0])
        .toBeLessThan(electron.shell.trashItem.mock.invocationCallOrder[0]);
      expect(removeTrashedImages).toHaveBeenCalledWith([]);
      expect(electron.shell.trashItem.mock.invocationCallOrder[0])
        .toBeLessThan(removeTrashedImages.mock.invocationCallOrder[0]);
    } finally {
      consoleError.mockRestore();
    }
  });

  test.each([{ size: 21 }, { mtimeMs: 101.75 }])(
    'skips a same-path replacement during a batch when its version differs: %j', async (change) => {
      const { electron } = setupMainProcess();
      const firstPath = '/photos/trip/first.jpg';
      const secondPath = '/photos/trip/second.jpg';
      const original = { isFile: () => true, size: 20, mtimeMs: 100.75 };
      let replaced = false;
      fs.promises.stat.mockImplementation(async (target) => (
        target === secondPath && replaced ? { ...original, ...change } : original
      ));
      electron.shell.trashItem.mockImplementationOnce(async () => { replaced = true; });

      const first = await electron.ipcMain.invoke(CHANNELS.TRASH_IMAGE, { path: firstPath, size: 20, mtimeMs: 100.75 });
      const second = await electron.ipcMain.invoke(CHANNELS.TRASH_IMAGE, { path: secondPath, size: 20, mtimeMs: 100.75 });

      expect(first).toMatchObject({ success: true });
      expect(second).toMatchObject({ success: false, skipped: true, conflict: 'file-changed' });
      expect(electron.shell.trashItem.mock.calls).toEqual([[firstPath]]);
      const { captureTrashedImageFavorites } = require('../../src/main/services/FavoritesService');
      expect(captureTrashedImageFavorites).toHaveBeenCalledTimes(1);
    }
  );

  test('rechecks file identity after looking up favorites, immediately before trashing', async () => {
    const { electron } = setupMainProcess();
    const filePath = '/photos/trip/changed.jpg';
    const original = { isFile: () => true, size: 20, mtimeMs: 100, ino: 1 };
    fs.promises.stat.mockResolvedValueOnce(original).mockResolvedValueOnce({ ...original, ino: 2 });

    const result = await electron.ipcMain.invoke(CHANNELS.TRASH_IMAGE, { path: filePath, size: 20, mtimeMs: 100 });

    expect(result).toMatchObject({ success: false, skipped: true, conflict: 'file-changed' });
    expect(electron.shell.trashItem).not.toHaveBeenCalled();
  });

  test.each(['tif', 'tiff', 'jfif'])('moves .%s files to the trash', async extension => {
    const { electron } = setupMainProcess();
    const target = '/photos/trip/image.' + extension;
    expect(await electron.ipcMain.invoke(CHANNELS.TRASH_IMAGE, target)).toMatchObject({ success: true });
    expect(electron.shell.trashItem).toHaveBeenCalledWith(target);
  });

  test('rejects a non-image file before moving it to trash', async () => {
    const { electron } = setupMainProcess();

    const result = await electron.ipcMain.invoke(CHANNELS.TRASH_IMAGE, '/photos/trip/notes.txt');

    expect(result.success).toBe(false);
    expect(result.error).toBe('不支持删除此文件类型');
    expect(electron.shell.trashItem).not.toHaveBeenCalled();
  });

  test('rejects directories before moving them to trash', async () => {
    const { electron } = setupMainProcess();
    fs.promises.stat.mockResolvedValueOnce({
      isFile: () => false
    });

    const result = await electron.ipcMain.invoke(CHANNELS.TRASH_IMAGE, '/photos/trip');

    expect(result.success).toBe(false);
    expect(result.error).toBe('目标不是图片文件');
    expect(electron.shell.trashItem).not.toHaveBeenCalled();
  });

  test('returns an error when trashItem fails', async () => {
    const { electron } = setupMainProcess();
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    electron.shell.trashItem.mockRejectedValueOnce(new Error('trash unavailable'));

    const result = await electron.ipcMain.invoke(CHANNELS.TRASH_IMAGE, '/photos/trip/IMG_0001.jpg');

    expect(result.success).toBe(false);
    expect(result.error).toBe('trash unavailable');
    consoleErrorSpy.mockRestore();
  });
});
