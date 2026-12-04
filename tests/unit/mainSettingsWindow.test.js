/** @jest-environment node */

const CHANNELS = require('../../src/common/ipc-channels');
const { setupMainProcess } = require('../helpers/mainProcessHarness');

test.each([
  [{ deletedCount: 3, failedCount: 0, partial: false }, true, true],
  [{ deletedCount: 2, failedCount: 1, partial: true }, false, true],
  [{ deletedCount: 0, failedCount: 1, partial: false }, false, false]
])('清理缩略图缓存保留成功和失败数量，并仅在清理实际完成时通知窗口：%j', async (result, success, broadcast) => {
  const { electron } = setupMainProcess();
  const { thumbnailService } = require('../../src/main/services/ThumbnailService');
  thumbnailService.clearCache = jest.fn().mockResolvedValue(result);
  const win = new electron.BrowserWindow();
  require('../../src/main/services/WindowService').windows.add(win);

  await expect(electron.ipcMain.invoke(CHANNELS.CLEAR_THUMBNAIL_CACHE))
    .resolves.toMatchObject({ ...result, success });
  if (broadcast) {
    expect(win.webContents.send).toHaveBeenCalledWith(CHANNELS.THUMBNAIL_CACHE_INVALIDATED,
      expect.objectContaining({ reason: 'cleared' }));
  } else {
    expect(win.webContents.send).not.toHaveBeenCalled();
  }
});

test('打开设置时复用并恢复已有窗口，关闭后可重新创建', async () => {
  const { electron } = setupMainProcess();
  const { createWindow } = require('../../src/main/services/WindowService');
  const first = new electron.BrowserWindow();
  const second = new electron.BrowserWindow();
  first.id = 1;
  second.id = 2;
  first.isDestroyed = jest.fn(() => false);
  first.isMinimized = jest.fn(() => true);
  createWindow.mockReturnValueOnce(first).mockReturnValueOnce(second);

  const open = () => electron.ipcMain.invoke(CHANNELS.OPEN_SETTINGS_WINDOW);
  expect(await open()).toEqual({ success: true, windowId: first.id });
  expect(await open()).toEqual({ success: true, windowId: first.id });
  expect(createWindow).toHaveBeenCalledTimes(1);
  expect(first.restore).toHaveBeenCalledTimes(1);
  expect(first.focus).toHaveBeenCalledTimes(1);

  first.isDestroyed.mockReturnValue(true);
  first.emit('closed');
  expect(await open()).toEqual({ success: true, windowId: second.id });
  expect(createWindow).toHaveBeenCalledTimes(2);
});

test('快捷键帮助选择设置窗口的快捷键标签，不新开第二个窗口', async () => {
  const { electron } = setupMainProcess();
  const { createWindow } = require('../../src/main/services/WindowService');
  const win = new electron.BrowserWindow();
  createWindow.mockReturnValue(win);

  await electron.ipcMain.invoke(CHANNELS.OPEN_SETTINGS_WINDOW, 'shortcuts');
  expect(createWindow).toHaveBeenCalledWith(null, expect.objectContaining({ hashUrl: '#/settings?tab=shortcuts' }));
  await electron.ipcMain.invoke(CHANNELS.OPEN_SETTINGS_WINDOW, 'shortcuts');
  expect(win.webContents.send).not.toHaveBeenCalled();
  const snapshotHandler = electron.ipcMain._handlers.get(CHANNELS.UPDATE_APP_MENU);
  snapshotHandler({ sender: win.webContents }, { kind: 'settings' });
  expect(win.webContents.send).toHaveBeenCalledWith(CHANNELS.MENU_COMMAND, { command: 'show-shortcuts' });
  expect(createWindow).toHaveBeenCalledTimes(1);
});

test('原生全屏查询和切换仅作用于发起请求的窗口', () => {
  const { electron } = setupMainProcess();
  const focused = new electron.BrowserWindow();
  const sender = new electron.BrowserWindow();
  electron.BrowserWindow.getFocusedWindow.mockReturnValue(focused);
  const input = { sender: sender.webContents };
  const getFullscreen = electron.ipcMain._handlers.get(CHANNELS.GET_WINDOW_FULLSCREEN);
  const toggleFullscreen = electron.ipcMain._handlers.get(CHANNELS.TOGGLE_WINDOW_FULLSCREEN);
  expect(getFullscreen(input)).toBe(false);
  toggleFullscreen(input);
  expect(sender.setFullScreen).toHaveBeenLastCalledWith(true);
  sender.isFullScreen.mockReturnValue(true);
  expect(getFullscreen(input)).toBe(true);
  toggleFullscreen(input);
  expect(sender.setFullScreen).toHaveBeenLastCalledWith(false);
  expect(focused.setFullScreen).not.toHaveBeenCalled();
});

test('切换聚焦窗口更新系统菜单，原生窗口事件同步全屏状态', async () => {
  const { electron, startApp } = setupMainProcess();
  const browse = new electron.BrowserWindow();
  const settings = new electron.BrowserWindow();
  require('../../src/main/services/WindowService').createWindow.mockReturnValue(browse);
  electron.BrowserWindow.getFocusedWindow.mockReturnValue(browse);
  await startApp();
  const menu = electron.Menu.setApplicationMenu.mock.lastCall[0];
  const update = electron.ipcMain._handlers.get(CHANNELS.UPDATE_APP_MENU);
  update({ sender: browse.webContents }, { kind: 'folder', up: true, viewMode: 'grid' });
  update({ sender: settings.webContents }, { kind: 'settings' });
  expect(menu.getMenuItemById('up').enabled).toBe(true);
  expect(menu.getMenuItemById('view-grid')).toMatchObject({ enabled: true, checked: true });

  electron.BrowserWindow.getFocusedWindow.mockReturnValue(settings);
  electron.app.emit('browser-window-focus', {}, settings);
  expect(menu.getMenuItemById('up').enabled).toBe(false);
  expect(menu.getMenuItemById('view-grid')).toMatchObject({ enabled: false, checked: false });
  expect(menu.getMenuItemById('close-tab').label).toBe('关闭当前窗口');

  electron.app.emit('browser-window-created', {}, settings);
  settings.isFullScreen.mockReturnValue(true);
  settings.emit('enter-full-screen');
  expect(settings.webContents.send).toHaveBeenLastCalledWith(CHANNELS.WINDOW_FULLSCREEN_CHANGED, true);
  expect(menu.getMenuItemById('fullscreen').label).toBe('退出全屏');
  settings.isFullScreen.mockReturnValue(false);
  settings.emit('leave-full-screen');
  expect(settings.webContents.send).toHaveBeenLastCalledWith(CHANNELS.WINDOW_FULLSCREEN_CHANGED, false);
  const fullscreen = menu.getMenuItemById('fullscreen');
  expect(fullscreen.label).toBe('进入全屏');
  fullscreen.click();
  expect(settings.setFullScreen).toHaveBeenCalledWith(true);
  expect(browse.setFullScreen).not.toHaveBeenCalled();
});
