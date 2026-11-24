/** @jest-environment node */

const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');
const { createDirectoryWatchService } = require('../../src/main/services/DirectoryWatchService');
const { createDirectorySnapshotService } = require('../../src/main/services/DirectorySnapshotService');
const { CosLibraryService } = require('../../src/main/services/CosLibraryService');

describe('batch 2 stability and race condition fixes', () => {
  test('DirectoryWatchService: stale watcher error does not close newer watcher', () => {
    const watchers = [];
    const service = createDirectoryWatchService({
      debounceMs: 20,
      logger: { warn: jest.fn() },
      fsWatch: () => {
        const w = new EventEmitter();
        w.close = jest.fn();
        watchers.push(w);
        return w;
      }
    });

    const onChangeA = jest.fn();
    const onChangeB = jest.fn();
    expect(service.watch('wc:1', '/dir-a', onChangeA)).toBe(true);
    expect(service.watch('wc:1', '/dir-b', onChangeB)).toBe(true);

    // Old watcher emits a late error after being replaced
    watchers[0].emit('error', new Error('late error'));
    expect(watchers[1].close).not.toHaveBeenCalled();

    service.closeAll();
    expect(watchers[1].close).toHaveBeenCalledTimes(1);
  });

  test('DirectorySnapshotService: special colon filename in child does not crash parent scan', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pav-special-name-'));
    try {
      const sub = path.join(root, 'sub');
      fs.mkdirSync(sub, { recursive: true });
      fs.writeFileSync(path.join(sub, '001.jpg'), 'ok');
      // macOS allows ':' in POSIX filenames (shown as '/' in Finder)
      fs.writeFileSync(path.join(sub, 'X:bad.jpg'), 'special');

      const service = createDirectorySnapshotService();
      const locator = {
        ref: { sourceId: 'src_11111111-1111-4111-8111-111111111111', relativePath: '' },
        absolutePath: root,
        name: path.basename(root),
        pathFlavor: 'posix'
      };
      const snapshot = await service.scanDirectorySnapshot(locator, { useCache: false });
      expect(snapshot.status).toBe('ready');
      expect(snapshot.children).toHaveLength(1);
      expect(snapshot.children[0].facts.directMediaCount).toBe(1);
      expect(snapshot.children[0].completeness.directMedia).toBe('partial');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('CosLibraryService: invalidateMediaPath removes deleted image and partial set error does not freeze healthy sets', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pav-cos-fix-'));
    try {
      const rootDir = path.join(tmp, 'cos-root');
      const setA = path.join(rootDir, 'SetA');
      const setB = path.join(rootDir, 'SetB');
      fs.mkdirSync(setA, { recursive: true });
      fs.mkdirSync(setB, { recursive: true });
      fs.writeFileSync(path.join(setA, 'cosset.json'), JSON.stringify({
        schema: 'cosset/1', id: 'set-a', display_name: 'Set A', cosers: ['C1'], characters: ['Ch1']
      }));
      fs.writeFileSync(path.join(setA, '001.jpg'), 'img1');
      fs.writeFileSync(path.join(setA, '002.jpg'), 'img2');
      fs.writeFileSync(path.join(setB, 'cosset.json'), JSON.stringify({
        schema: 'cosset/1', id: 'set-b', display_name: 'Set B', cosers: ['C1'], characters: ['Ch1']
      }));
      fs.writeFileSync(path.join(setB, '001.jpg'), 'img1');

      const service = new CosLibraryService({
        configPath: path.join(tmp, 'roots.json'),
        cachePath: path.join(tmp, 'catalog.json')
      });
      await service.addRoot(rootDir);
      expect(service.getStatus().summary.setCount).toBe(2);

      // Trash 001.jpg from SetA and invalidate
      const deletedPath = path.join(setA, '001.jpg');
      fs.unlinkSync(deletedPath);
      expect(service.invalidateMediaPath(deletedPath)).toBe(true);
      expect(service.getSet('set-a').imageCount).toBe(1);

      // Corrupt SetB's cosset.json and add a healthy SetC; SetC must still be indexed while SetB old snapshot is preserved
      fs.writeFileSync(path.join(setB, 'cosset.json'), '{ broken json');
      const setC = path.join(rootDir, 'SetC');
      fs.mkdirSync(setC, { recursive: true });
      fs.writeFileSync(path.join(setC, 'cosset.json'), JSON.stringify({
        schema: 'cosset/1', id: 'set-c', display_name: 'Set C', cosers: ['C2'], characters: ['Ch2']
      }));
      fs.writeFileSync(path.join(setC, '001.jpg'), 'img1');

      await service.refresh();
      expect(service.getStatus().summary.setCount).toBe(3);
      expect(service.getSet('set-c')).not.toBeNull();
      expect(service.getSet('set-b')).not.toBeNull();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
