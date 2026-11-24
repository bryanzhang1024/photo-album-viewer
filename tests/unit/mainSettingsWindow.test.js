/** @jest-environment node */

const CHANNELS = require('../../src/common/ipc-channels');
const { setupMainProcess } = require('../helpers/mainProcessHarness');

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
