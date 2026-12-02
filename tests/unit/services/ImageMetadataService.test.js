/** @jest-environment node */

const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const { setupMainProcess } = require('../../helpers/mainProcessHarness');

test('reads original size and basic EXIF for an approved image on demand', async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pav-metadata-'));
  try {
    const file = path.join(dir, 'sample.jpg');
    await sharp({ create: { width: 16, height: 9, channels: 3, background: 'red' } })
      .jpeg().withExif({ IFD0: { Model: 'Test camera' }, IFD2: { DateTimeOriginal: '2024:12:01 12:34:56' } }).toFile(file);
    const { electron } = setupMainProcess();
    await expect(electron.ipcMain.invoke('get-image-metadata', file)).resolves.toMatchObject({
      success: true, metadata: { width: 16, height: 9, format: 'jpeg', camera: 'Test camera', capturedAt: '2024:12:01 12:34:56' }
    });
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});
