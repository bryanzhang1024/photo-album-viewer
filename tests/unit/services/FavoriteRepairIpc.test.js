/** @jest-environment node */

const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const CHANNELS = require('../../../src/common/ipc-channels');

jest.mock('electron', () => ({
  ...require('../../helpers/electronMock').createElectronMocks(),
  dialog: { showOpenDialog: jest.fn() }
}));

test('收藏 IPC 增量补录旧记录、用原生选择建立方案，提交与撤销均广播', async () => {
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'pav-favorites-ipc-'));
  const profile = path.join(fixture, 'profile');
  const source = path.join(fixture, 'source');
  const destination = path.join(fixture, 'destination');
  await Promise.all([profile, source, destination].map((folder) => fs.mkdir(folder)));
  const oldPath = path.join(source, '001.jpg');
  const otherPath = path.join(source, 'wrong-size.jpg');
  const newPath = path.join(destination, 'renamed.jpg');
  await fs.writeFile(oldPath, 'original');
  await fs.writeFile(otherPath, 'wrong');
  const registry = path.join(profile, 'favorites.json');
  await fs.writeFile(registry, JSON.stringify({
    folders: [],
    albums: [],
    images: [
      { id: 'legacy', path: oldPath, size: 8, addedAt: 123, extra: 'keep' },
      { id: 'size-conflict', path: otherPath, size: 1 }
    ],
    collections: [{ id: 'legacy-collection' }],
    version: 7
  }));

  jest.resetModules();
  const electron = require('electron');
  electron.app.getPath.mockReturnValue(profile);
  const service = require('../../../src/main/services/FavoritesService');
  try {
    const approveRepairLocation = jest.fn().mockResolvedValue(true);
    service.registerIpcHandlers({ approveRepairLocation });
    const win = electron.BrowserWindow();
    let onBackfill;
    const backfilled = new Promise((resolve) => { onBackfill = resolve; });
    win.webContents.send.mockImplementation((_channel, payload) => {
      if (payload.version === 8) onBackfill(payload);
    });
    const invoke = (channel, ...args) => electron.ipcMain.invoke(channel, ...args);
    expect((await invoke(CHANNELS.LOAD_FAVORITES)).images[0].identity).toBeUndefined();
    const enriched = await backfilled;
    expect(enriched.images[0]).toMatchObject({
      id: 'legacy', addedAt: 123, extra: 'keep',
      identity: { schemaVersion: 1, type: 'file', size: 8, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) }
    });
    expect(enriched.images[1].identity).toBeUndefined();

    await fs.copyFile(oldPath, newPath);
    await fs.writeFile(oldPath, 'replaced');
    const inspection = await invoke(CHANNELS.INSPECT_FAVORITES, { collection: 'images', id: 'legacy' });
    expect(inspection.items).toEqual([
      { collection: 'images', id: 'legacy', status: 'missing', reason: 'identity-conflict', path: oldPath }
    ]);
    electron.dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [destination] });
    const chosen = await invoke(CHANNELS.CHOOSE_FAVORITE_REPAIR_LOCATION, 'directory');
    expect(electron.dialog.showOpenDialog).toHaveBeenCalledWith({ properties: ['openDirectory'] });
    expect(approveRepairLocation).toHaveBeenCalledWith(destination);
    const plan = await invoke(CHANNELS.PLAN_FAVORITE_REPAIR, { selectionId: chosen.selectionId });
    const candidate = plan.items.find((entry) => entry.id === 'legacy').candidates[0];
    expect(candidate).toMatchObject({ verified: true, path: newPath });
    const commit = await invoke(CHANNELS.COMMIT_FAVORITE_REPAIR, {
      planId: plan.planId,
      selections: [{ collection: 'images', id: 'legacy', candidateId: candidate.id }]
    });
    expect(commit).toMatchObject({ success: true, version: 9, appliedCount: 1 });
    expect(win.webContents.send).toHaveBeenLastCalledWith(CHANNELS.FAVORITES_UPDATED, commit.data);
    expect(commit.data.images[0]).toMatchObject({ id: 'legacy', path: newPath, addedAt: 123 });

    const undo = await invoke(CHANNELS.UNDO_FAVORITE_REPAIR, { batchId: commit.batchId });
    expect(undo).toMatchObject({ success: true, version: 10, restoredCount: 1 });
    expect(win.webContents.send).toHaveBeenLastCalledWith(CHANNELS.FAVORITES_UPDATED, undo.data);
    expect(JSON.parse(await fs.readFile(registry, 'utf8'))).toMatchObject({
      images: [enriched.images[0], enriched.images[1]],
      collections: [{ id: 'legacy-collection' }]
    });
  } finally {
    service.stopFavoritesWatcher();
    await fs.rm(fixture, { recursive: true, force: true });
  }
});
