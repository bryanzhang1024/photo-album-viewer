import { mockOrientationProbes } from '../helpers/viewerOrientationMock';
import { mockConfirmDialog } from '../helpers/confirmDialogMock';
const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');
const { setImmediate } = require('timers');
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

const { act, fireEvent, render, renderHook, screen, within } = require('@testing-library/react');
const React = require('react');
const CosSetAlbumPage = require('../../src/ui/features/cos/CosSetAlbumPage').default;
const useCosFavorites = require('../../src/ui/features/cos/useCosFavorites').default;
const FavoritesPage = require('../../src/ui/features/favorites/FavoritesPage').default;
const ImageViewer = require('../../src/ui/components/ImageViewer').default;
const { CHANNELS } = require('../../src/ui/data/ipc');

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function withCosFixture(run) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pav-cos-race-'));
  const configPath = path.join(tmp, 'roots.json');
  const cachePath = path.join(tmp, 'catalog.json');
  const service = new CosLibraryService({ configPath, cachePath, fs: { ...fs.promises } });
  const makeRoot = (id) => {
    const root = path.join(tmp, id);
    const album = path.join(root, 'album');
    fs.mkdirSync(album, { recursive: true });
    fs.writeFileSync(path.join(album, 'cosset.json'), JSON.stringify({ schema: 'cosset/1', id }));
    for (const name of ['001.jpg', '002.jpg']) fs.writeFileSync(path.join(album, name), name);
    return root;
  };
  try {
    await run({ service, makeRoot, configPath, cachePath });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('Cos discards deleted media from a scan that already enumerated the photo', async () => {
  await withCosFixture(async ({ service, makeRoot, cachePath }) => {
    const root = makeRoot('set-a');
    await service.addRoot(root);
    const deleted = path.join(root, 'album', '001.jpg');
    await service.refresh({ onProgress: () => {
      fs.unlinkSync(deleted);
      service.invalidateMediaPath(deleted);
    } });

    const page = await service.getSetImagesPage('set-a');
    expect(page.images.map((image) => image.name)).toEqual(['002.jpg']);
    const cache = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    expect(Object.values(cache.rootCatalogs)[0].sets[0].imageCount).toBe(1);
  });
});

test('Cos keeps the previous roots and catalog when a config write fails', async () => {
  await withCosFixture(async ({ service, makeRoot, configPath }) => {
    await service.addRoot(makeRoot('set-a'));
    const [root] = service.getStatus().roots;
    const rename = service.fs.rename;
    service.fs.rename = async (from, to) => {
      if (to === configPath) throw new Error('write failed');
      await rename(from, to);
    };
    await expect(service.addRoot(makeRoot('set-b'))).rejects.toThrow('write failed');
    expect(service.getStatus().roots).toEqual([root]);
    await expect(service.removeRoot(root.id)).rejects.toThrow('write failed');
    expect(service.getStatus().roots).toEqual([root]);
    expect(service.getSet('set-a')).not.toBeNull();
  });
});

test('Cos indexes the newly added root even if an older refresh starts during the config write', async () => {
  await withCosFixture(async ({ service, makeRoot, configPath, cachePath }) => {
    await service.addRoot(makeRoot('set-a'));
    const configStarted = deferred();
    const cacheStarted = deferred();
    const configWritten = deferred();
    const finishConfig = deferred();
    const finishCache = deferred();
    const rename = service.fs.rename;
    service.fs.rename = async (from, to) => {
      if (to === configPath) {
        configStarted.resolve();
        await finishConfig.promise;
      }
      if (to === cachePath) {
        cacheStarted.resolve();
        await finishCache.promise;
      }
      await rename(from, to);
      if (to === configPath) configWritten.resolve();
    };

    const adding = service.addRoot(makeRoot('set-b'));
    await configStarted.promise;
    const earlier = service.refresh();
    await cacheStarted.promise;
    finishConfig.resolve();
    await configWritten.promise;
    // Let the add operation handle the completed config write before releasing the older scan.
    await new Promise((done) => setImmediate(done));
    finishCache.resolve();
    await Promise.all([adding, earlier]);
    expect(service.getSet('set-b')).not.toBeNull();
  });
});

const photos = Array.from({ length: 123 }, (_, index) => ({
  path: `/album/photo-${index + 1}.jpg`,
  name: `photo-${index + 1}.jpg`
}));
const emptyFavorites = { version: 1, folders: [], albums: [], images: [], collections: [] };

function installIpc(handler = () => undefined) {
  const listeners = new Map();
  window.electronAPI = {
    platform: 'darwin',
    getLocalImageUrl: (imagePath) => imagePath,
    invoke: jest.fn(async (channel, ...args) => {
      const result = handler(channel, ...args);
      if (result !== undefined) return result;
      if (channel === CHANNELS.LOAD_FAVORITES) return emptyFavorites;
      if (channel === CHANNELS.COS_GET_SET) return { id: 'set-a', displayName: 'Set A' };
      return null;
    }),
    on: (channel, listener) => {
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel).add(listener);
      return () => listeners.get(channel).delete(listener);
    }
  };
  return (channel, payload) => {
    for (const listener of listeners.get(channel) || []) listener(payload);
  };
}

function albumPage(images, offset, limit) {
  return {
    images: images.slice(offset, offset + limit),
    totalCount: images.length,
    hasMore: offset + limit < images.length
  };
}

beforeEach(() => window.localStorage.clear());
afterEach(() => jest.restoreAllMocks());

test('Cos refresh broadcasts neither force another refresh nor close the viewer', async () => {
  const requests = [];
  const emit = installIpc((channel, _setId, options) => {
    if (channel !== CHANNELS.COS_GET_SET_IMAGES) return;
    requests.push(options);
    if (options.forceRefresh && requests.length <= 3) {
      queueMicrotask(() => emit(CHANNELS.COS_LIBRARY_UPDATED, { type: 'index-ready', refreshing: false }));
    }
    return albumPage(photos.slice(0, 2), options.offset, options.limit);
  });
  const { container } = render(<CosSetAlbumPage setId="set-a" />);
  await screen.findByText(photos[0].name);
  fireEvent.click(container.querySelector('.grid-card'));
  await act(async () => emit(CHANNELS.COS_LIBRARY_UPDATED, { type: 'index-ready', refreshing: false }));
  expect(requests).toHaveLength(2);
  expect(requests[1].forceRefresh).toBeUndefined();
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  await act(async () => fireEvent(window, new Event('pav:refresh')));
  expect(requests.filter((options) => options.forceRefresh)).toHaveLength(1);
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});

test('Cos ignores a page in flight during deletion and retries at the shortened offset', async () => {
  const latePage = deferred();
  const offsets = [];
  let available = photos;
  installIpc((channel, target, options) => {
    if (channel === CHANNELS.COS_GET_SET_IMAGES) {
      offsets.push(options.offset);
      if (offsets.length === 2) return latePage.promise;
      return albumPage(available, options.offset, options.limit);
    }
    if (channel === CHANNELS.TRASH_IMAGE) {
      available = available.filter((image) => image.path !== target);
      return { success: true };
    }
  });
  mockConfirmDialog().mockResolvedValue(true);
  const { container } = render(<CosSetAlbumPage setId="set-a" />);
  await screen.findByText(photos[0].name);
  fireEvent.click(container.querySelector('.grid-card'));
  const viewer = within(screen.getByRole('dialog'));
  // Walk to the end of the loaded prefix; the grid only renders a virtual window.
  for (let index = 1; index < 120; index += 1) fireEvent.keyDown(window, { key: 'ArrowRight' });
  fireEvent.load(viewer.getByAltText(photos[119].name));
  fireEvent.keyDown(window, { key: 'ArrowRight' });
  expect(offsets).toEqual([0, 120]);
  await act(async () => fireEvent.keyDown(window, { key: 'Backspace', metaKey: true }));
  await act(async () => latePage.resolve(albumPage(available, 120, 120)));
  fireEvent.keyDown(window, { key: 'ArrowRight' });
  expect(await viewer.findByAltText(photos[120].name)).toBeInTheDocument();
  expect(offsets).toEqual([0, 120, 119]);
});

test('viewer does not wrap at the start of an incomplete album', async () => {
  installIpc();
  render(<ImageViewer images={photos.slice(0, 3)} hasMore onLoadMore={jest.fn()} />);
  await act(async () => fireEvent.keyDown(window, { key: 'ArrowLeft' }));
  expect(screen.getByAltText(photos[0].name)).toBeInTheDocument();
});

test('viewer stays where the user navigated while a page was loading', async () => {
  installIpc();
  const onLoadMore = jest.fn();
  const { rerender } = render(<ImageViewer images={photos.slice(0, 3)} initialIndex={2} hasMore onLoadMore={onLoadMore} />);
  fireEvent.keyDown(window, { key: 'ArrowRight' });
  expect(onLoadMore).toHaveBeenCalledTimes(1);
  await act(async () => fireEvent.keyDown(window, { key: 'ArrowLeft' }));
  rerender(<ImageViewer images={photos.slice(0, 4)} initialIndex={2} hasMore onLoadMore={onLoadMore} />);
  expect(screen.getByAltText(photos[1].name)).toBeInTheDocument();
});

test('viewer resets transforms and releases a broken right pane after deletion', async () => {
  installIpc((channel) => channel === CHANNELS.TRASH_IMAGE ? { success: true } : undefined);
  mockConfirmDialog().mockResolvedValue(true);
  function Viewer() {
    const [images, setImages] = React.useState(photos.slice(0, 3));
    return <ImageViewer images={images} onDeleted={(deleted) => setImages(images.filter((image) => image !== deleted))} />;
  }
  const probe = mockOrientationProbes();
  try {
    render(<Viewer />);
    fireEvent.keyDown(window, { key: 'v' });
    await probe.complete(...photos.slice(0, 3).map(photo => photo.name));
  } finally {
    probe.restore();
  }
  fireEvent.keyDown(window, { key: '+' });
  fireEvent.keyDown(window, { key: 'e' });
  fireEvent.error(screen.getByAltText(photos[1].name));
  await act(async () => fireEvent.keyDown(window, { key: 'Backspace', metaKey: true }));
  expect(screen.getByAltText(photos[2].name)).toHaveStyle({ transform: 'translate(0px, 0px) rotate(0deg)' });
});

test.each(['Cos', 'favorites page', 'viewer'])('%s ignores old LOAD and broadcast snapshots', async (consumer) => {
  const lateLoad = deferred();
  const emit = installIpc((channel) => {
    if (channel === CHANNELS.LOAD_FAVORITES) return lateLoad.promise;
  });
  let checkFavorite;
  if (consumer === 'Cos') {
    const { result } = renderHook(() => useCosFavorites());
    checkFavorite = () => expect(result.current.isPhotoFavorited(photos[0].path)).toBe(true);
  } else if (consumer === 'favorites page') {
    render(<FavoritesPage />);
    checkFavorite = () => {
      fireEvent.click(screen.getByRole('button', { name: /^单张图片/ }));
      expect(screen.getByText(photos[0].name)).toBeInTheDocument();
    };
  } else {
    render(<ImageViewer images={photos.slice(0, 1)} />);
    checkFavorite = () => expect(screen.getByRole('button', { name: '收藏' })).toHaveAttribute('aria-pressed', 'true');
  }
  await act(async () => emit(CHANNELS.FAVORITES_UPDATED, { ...emptyFavorites, version: 3, images: [photos[0]] }));
  checkFavorite();
  await act(async () => lateLoad.resolve(emptyFavorites));
  await act(async () => emit(CHANNELS.FAVORITES_UPDATED, { ...emptyFavorites, version: 2 }));
  checkFavorite();
});

test('favorites page retries removal using the latest version without losing concurrent changes', async () => {
  let stored = { ...emptyFavorites, images: [photos[0]] };
  const versions = [];
  const emit = installIpc((channel, next, version) => {
    if (channel === CHANNELS.LOAD_FAVORITES) return stored;
    if (channel === CHANNELS.SAVE_FAVORITES) {
      versions.push(version);
      if (version === 1) {
        stored = { ...stored, version: 2, images: photos.slice(0, 2) };
        return { conflict: true, currentVersion: 2, error: '版本冲突' };
      }
      stored = { ...next, version: 3 };
      emit(CHANNELS.FAVORITES_UPDATED, stored);
      return { success: true };
    }
  });
  render(<FavoritesPage />);
  fireEvent.click(await screen.findByRole('button', { name: /^单张图片/ }));
  await screen.findByText(photos[0].name);
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '取消收藏' })));
  expect(versions).toEqual([1, 2]);
  expect(screen.queryByText(photos[0].name)).not.toBeInTheDocument();
  expect(screen.getByText(photos[1].name)).toBeInTheDocument();
});
