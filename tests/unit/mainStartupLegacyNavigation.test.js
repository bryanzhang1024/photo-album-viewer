/** @jest-environment node */

const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { setupMainProcess } = require('../helpers/mainProcessHarness');

test('startup uses the v3 state without modifying legacy navigation backups', async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'pav-navigation-backups-'));
  try {
    const backups = new Map([
      ['library-sources.json', '{"legacy":"sources"}'],
      ['approved-roots.json', '{"legacy":"roots"}']
    ]);
    for (const [name, contents] of backups) await fs.writeFile(path.join(profile, name), contents);
    const { electron, startApp, createSourceRootService } = setupMainProcess({
      configureElectron(mock) { mock.app.getPath.mockReturnValue(profile); }
    });
    require('../../src/main/services/WindowService').createWindow.mockReturnValue(new electron.BrowserWindow());

    await startApp();

    expect(createSourceRootService).toHaveBeenCalledWith(expect.objectContaining({
      registryPath: path.join(profile, 'library-sources-v3.json')
    }));
    for (const [name, contents] of backups) {
      await expect(fs.readFile(path.join(profile, name), 'utf8')).resolves.toBe(contents);
    }
  } finally {
    await fs.rm(profile, { recursive: true, force: true });
  }
});
