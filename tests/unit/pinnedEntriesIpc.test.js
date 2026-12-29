/** @jest-environment node */

const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const CHANNELS = require('../../src/common/ipc-channels');
const { setupMainProcess } = require('../helpers/mainProcessHarness');
const { createBrowserWindowStub } = require('../helpers/electronMock');

test('writes a single shared userData registry and broadcasts mutations to live windows only', async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'pav-pins-ipc-'));
  try {
    const { electron } = setupMainProcess({
      configureElectron: ({ app }) => app.getPath.mockReturnValue(profile)
    });
    const { windows } = require('../../src/main/services/WindowService');
    const main = createBrowserWindowStub();
    const ephemeral = createBrowserWindowStub();
    const destroyed = createBrowserWindowStub();
    destroyed.webContents.isDestroyed.mockReturnValue(true);
    for (const window of [main, ephemeral, destroyed]) windows.add(window);
    expect(await electron.ipcMain.invoke(CHANNELS.PINNED_ENTRIES_LIST)).toEqual({
      ok: true, snapshot: { revision: 0, entries: [] }
    });
    const result = await electron.ipcMain.invoke(CHANNELS.PINNED_ENTRIES_MUTATE, {
      revision: 0, action: 'add', target: { kind: 'favorites' }
    });
    expect(result).toMatchObject({ ok: true, snapshot: { revision: 1 } });
    for (const window of [main, ephemeral]) {
      expect(window.webContents.send).toHaveBeenCalledWith(CHANNELS.PINNED_ENTRIES_UPDATED, result.snapshot);
    }
    expect(destroyed.webContents.send).not.toHaveBeenCalled();
    expect(await electron.ipcMain.invoke(CHANNELS.PINNED_ENTRIES_LIST)).toEqual(result);
    expect(await fs.readdir(profile)).toContain('pinned-entries.json');
  } finally {
    await fs.rm(profile, { recursive: true, force: true });
  }
});
