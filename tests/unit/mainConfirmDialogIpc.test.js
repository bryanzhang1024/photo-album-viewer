/** @jest-environment node */

const CHANNELS = require('../../src/common/ipc-channels');
const { setupMainProcess } = require('../helpers/mainProcessHarness');

test('the native confirmation is attached to its sender, defaults to cancel, and accepts only the explicit action', async () => {
  const { electron } = setupMainProcess({
    configureElectron({ dialog }) {
      dialog.showMessageBox = jest.fn().mockResolvedValueOnce({ response: 0 }).mockResolvedValueOnce({ response: 1 });
    }
  });
  const focused = new electron.BrowserWindow();
  const sender = new electron.BrowserWindow();
  electron.BrowserWindow.getFocusedWindow.mockReturnValue(focused);
  const handler = electron.ipcMain._handlers.get(CHANNELS.CONFIRM_DIALOG);
  const request = { message: '移到废纸篓？', detail: '测试图片', confirmLabel: '移到废纸篓' };
  await expect(handler({ sender: sender.webContents }, request)).resolves.toBe(false);
  await expect(handler({ sender: sender.webContents }, request)).resolves.toBe(true);
  expect(electron.dialog.showMessageBox).toHaveBeenCalledWith(sender, expect.objectContaining({
    type: 'warning', message: request.message, detail: request.detail,
    buttons: ['取消', '移到废纸篓'], defaultId: 0, cancelId: 0
  }));

  await expect(handler({ sender: {} }, request)).resolves.toBe(false);
  expect(electron.dialog.showMessageBox).toHaveBeenCalledTimes(2);
});
