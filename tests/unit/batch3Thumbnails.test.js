import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import Thumb from '../../src/ui/components/Thumb';
import CosThumb from '../../src/ui/components/CosThumb';
import FolderCover from '../../src/ui/features/folder/FolderCover';
import { CHANNELS } from '../../src/ui/data/ipc';
import { clearRendererThumbnailCaches, invalidateThumbnailKey, loadThumbnail, loadThumbnailByPath } from '../../src/ui/data/thumbnails';
import { resolveBrowserImage } from '../../src/main/services/ImagePreviewService';

jest.mock('electron', () => ({
  app: { getPath: () => '/unused', isReady: () => true }
}));

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

const imagePath = '/photos/cover.jpg';
const thumbnailUrl = 'thumbnail-protocol://cover.webp';

describe('thumbnail consumers', () => {
  const api = window.electronAPI;
  let invalidate = api.on.mock.calls.find(([channel]) => channel === CHANNELS.THUMBNAIL_CACHE_INVALIDATED)?.[1];

  beforeEach(() => {
    clearRendererThumbnailCaches();
    api.on.mockImplementation((channel, listener) => {
      if (channel === CHANNELS.THUMBNAIL_CACHE_INVALIDATED) invalidate = listener;
    });
    api.invoke.mockReset();
  });

  function cards(showFolder = true, showCos = true) {
    return (
      <>
        {showFolder && <Thumb absolutePath={imagePath} />}
        {showCos && <CosThumb mediaId="cover" />}
      </>
    );
  }

  test.each([
    { rootPath: '/photos', relativePath: 'cover.jpg' },
    { absolutePath: imagePath }
  ])('reloads a mounted thumbnail when its file mtime changes: %j', async (location) => {
    const nextUrl = 'thumbnail-protocol://updated.webp';
    api.invoke.mockResolvedValueOnce(thumbnailUrl).mockResolvedValueOnce(nextUrl);
    const { container, rerender } = render(<Thumb {...location} mtimeMs={100} />);
    await waitFor(() => expect(container.querySelector('img')).toHaveAttribute('src', thumbnailUrl));
    rerender(<Thumb {...location} lastModified={200} />);
    await waitFor(() => expect(container.querySelector('img')).toHaveAttribute('src', nextUrl));
    expect(api.invoke.mock.calls.filter(([channel]) => channel === CHANNELS.GET_THUMBNAIL))
      .toEqual([[CHANNELS.GET_THUMBNAIL, imagePath, 0, 100], [CHANNELS.GET_THUMBNAIL, imagePath, 0, 200]]);
  });

  test('renders a cached thumbnail synchronously when a card remounts', async () => {
    api.invoke.mockResolvedValue(thumbnailUrl);
    await loadThumbnail('/photos', 'cover.jpg', 0, 100);

    const { container } = render(<Thumb rootPath="/photos" relativePath="cover.jpg" mtimeMs={100} />);
    expect(container.querySelector('img')).toHaveAttribute('src', thumbnailUrl);
    expect(container.querySelector('.thumb-empty')).toBeNull();
  });

  test('keeps a cached folder cover visible while its version is revalidated', async () => {
    const version = deferred();
    api.invoke.mockImplementation((channel) => (
      channel === CHANNELS.GET_IMAGE_METADATA ? version.promise : Promise.resolve(thumbnailUrl)
    ));
    await loadThumbnail('/photos', 'cover.jpg', 0, 100);

    const { container } = render(
      <Thumb rootPath="/photos" relativePath="cover.jpg" mtimeMs={100} coverRevision={1} />
    );
    expect(container.querySelector('img')).toHaveAttribute('src', thumbnailUrl);
    expect(container.querySelector('.thumb-empty')).toBeNull();
    version.resolve({ mtimeMs: 100 });
    await waitFor(() => expect(container.querySelector('img')).toHaveAttribute('src', thumbnailUrl));
  });

  test('only cancels when the last folder or Cos card for the same path unmounts', async () => {
    const pending = deferred();
    api.invoke.mockImplementation((channel) => {
      if (channel === CHANNELS.COS_GET_MEDIA_PATH) return Promise.resolve(imagePath);
      if (channel === CHANNELS.CANCEL_THUMBNAILS) return Promise.resolve();
      return pending.promise;
    });

    const view = render(cards());
    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith(CHANNELS.COS_GET_MEDIA_THUMBNAIL, 'cover'));
    view.rerender(cards(false, true));
    await act(async () => {});
    expect(api.invoke.mock.calls.filter(([channel]) => channel === CHANNELS.CANCEL_THUMBNAILS)).toEqual([]);

    view.unmount();
    await waitFor(() => expect(api.invoke.mock.calls.filter(([channel]) => channel === CHANNELS.CANCEL_THUMBNAILS))
      .toEqual([[CHANNELS.CANCEL_THUMBNAILS, [imagePath]]]));
    pending.resolve(null);
  });

  test('relative and absolute loads share pending requests and results by normalized path and mtime', async () => {
    const root = 'C:/photos';
    const nativePath = 'C:\\photos\\cover.jpg';
    const pending = deferred();
    api.invoke.mockReturnValueOnce(pending.promise).mockResolvedValue('thumbnail-protocol://next.webp');

    const relative = loadThumbnail(root, 'cover.jpg', 0, 100);
    const absolute = loadThumbnailByPath(nativePath, 300, 0, 100);
    pending.resolve(thumbnailUrl);
    expect(await Promise.all([relative, absolute])).toEqual([thumbnailUrl, thumbnailUrl]);
    await expect(loadThumbnailByPath(nativePath, 600, 0, 100)).resolves.toBe(thumbnailUrl);
    await expect(loadThumbnail(root, 'cover.jpg', 0, 200)).resolves.toBe('thumbnail-protocol://next.webp');
    expect(api.invoke.mock.calls).toEqual([
      [CHANNELS.GET_THUMBNAIL, 'C:/photos/cover.jpg', 0, 100],
      [CHANNELS.GET_THUMBNAIL, 'C:/photos/cover.jpg', 0, 200]
    ]);
  });

  test('a Thumb image error evicts the shared same-path result and retries once', async () => {
    const nextUrl = 'thumbnail-protocol://retried.webp';
    api.invoke.mockResolvedValueOnce(thumbnailUrl).mockResolvedValue(nextUrl);
    await loadThumbnail('/photos', 'cover.jpg', 0, 100);
    const { container } = render(<Thumb absolutePath={imagePath} mtimeMs={100} />);
    await waitFor(() => expect(container.querySelector('img')).toHaveAttribute('src', thumbnailUrl));
    fireEvent.error(container.querySelector('img'));
    await waitFor(() => expect(container.querySelector('img')).toHaveAttribute('src', nextUrl));
    expect(api.invoke).toHaveBeenLastCalledWith(CHANNELS.GET_THUMBNAIL, imagePath, 0, 100, { retryUrl: thumbnailUrl });
    await expect(loadThumbnail('/photos', 'cover.jpg', 0, 100)).resolves.toBe(nextUrl);
    fireEvent.error(container.querySelector('img'));
    expect(container.querySelector('img')).toBeNull();
    expect(api.invoke).toHaveBeenCalledTimes(2);
  });

  test('folder cover revalidates the selected file after a refresh with the same path and mtime', async () => {
    api.invoke.mockImplementation(async (channel, _path, _priority, _mtimeMs, options) => {
      if (channel === CHANNELS.GET_IMAGE_METADATA) return { mtimeMs: 100, size: 20 };
      return options?.size ? `thumbnail-protocol://${options.size}.webp` : thumbnailUrl;
    });
    const item = { relativePath: '', coverSamples: ['cover.jpg'], childCount: 0, coverRevision: 1 };
    const { container, rerender } = render(<FolderCover item={item} rootPath="/photos" />);
    await waitFor(() => expect(container.querySelector('img')).toHaveAttribute('src', 'thumbnail-protocol://20.webp'));

    api.invoke.mockImplementation(async (channel, _path, _priority, _mtimeMs, options) => {
      if (channel === CHANNELS.GET_IMAGE_METADATA) return { mtimeMs: 100, size: 24 };
      return options?.size ? `thumbnail-protocol://${options.size}.webp` : thumbnailUrl;
    });
    rerender(<FolderCover item={{ ...item, coverRevision: 2 }} rootPath="/photos" />);
    await waitFor(() => expect(container.querySelector('img')).toHaveAttribute('src', 'thumbnail-protocol://24.webp'));
  });

  test('Cos cover uses the current content version rather than a prior result for the same ID', async () => {
    let size = 20;
    let indexUpdated;
    api.on.mockImplementation((channel, listener) => {
      if (channel === CHANNELS.COS_LIBRARY_UPDATED) indexUpdated = listener;
    });
    api.invoke.mockImplementation(async (channel, _id, options) => {
      if (channel === CHANNELS.COS_GET_MEDIA_PATH) return { path: imagePath, mtimeMs: 100, size };
      return options?.size ? `thumbnail-protocol://${options.size}.webp` : thumbnailUrl;
    });
    const { container } = render(<CosThumb mediaId="same-cover" />);
    await waitFor(() => expect(container.querySelector('img')).toHaveAttribute('src', 'thumbnail-protocol://20.webp'));
    size = 24;
    act(() => indexUpdated({ type: 'index-ready' }));
    await waitFor(() => expect(container.querySelector('img')).toHaveAttribute('src', 'thumbnail-protocol://24.webp'));
  });

  test('an old cover error does not discard an in-flight thumbnail for a newer mtime', async () => {
    const newer = deferred();
    const newerUrl = 'thumbnail-protocol://updated.webp';
    const retriedUrl = 'thumbnail-protocol://retried.webp';
    api.invoke.mockResolvedValueOnce(thumbnailUrl).mockReturnValueOnce(newer.promise).mockResolvedValueOnce(retriedUrl);

    const { container } = render(<>
      <Thumb rootPath="/photos" relativePath="cover.jpg" mtimeMs={100} className="old-cover" />
      <Thumb absolutePath={imagePath} mtimeMs={200} className="new-cover" />
    </>);
    await waitFor(() => expect(container.querySelector('img.old-cover')).toHaveAttribute('src', thumbnailUrl));
    expect(api.invoke).toHaveBeenCalledWith(CHANNELS.GET_THUMBNAIL, imagePath, 0, 200);
    fireEvent.error(container.querySelector('img.old-cover'));
    await act(async () => newer.resolve(newerUrl));

    expect(container.querySelector('img.old-cover')).toHaveAttribute('src', retriedUrl);
    expect(container.querySelector('img.new-cover')).toHaveAttribute('src', newerUrl);
  });

  test('two same-version cards that report errors in succession share the in-flight retry', async () => {
    const retry = deferred();
    const retriedUrl = 'thumbnail-protocol://retried.webp';
    api.invoke.mockResolvedValueOnce(thumbnailUrl).mockReturnValueOnce(retry.promise).mockResolvedValue(retriedUrl);

    const { container } = render(<>
      <Thumb absolutePath={imagePath} mtimeMs={100} className="first-cover" />
      <Thumb absolutePath={imagePath} mtimeMs={100} className="second-cover" />
    </>);
    await waitFor(() => expect(container.querySelector('img.second-cover')).toHaveAttribute('src', thumbnailUrl));
    fireEvent.error(container.querySelector('img.first-cover'));
    expect(api.invoke).toHaveBeenCalledTimes(2);
    fireEvent.error(container.querySelector('img.second-cover'));
    await act(async () => retry.resolve(retriedUrl));

    expect(container.querySelector('img.first-cover')).toHaveAttribute('src', retriedUrl);
    expect(container.querySelector('img.second-cover')).toHaveAttribute('src', retriedUrl);
    expect(api.invoke).toHaveBeenCalledTimes(2);
  });

  test('a late image error does not evict a different cached URL for the same version', async () => {
    const retriedUrl = 'thumbnail-protocol://retried.webp';
    api.invoke.mockResolvedValueOnce(thumbnailUrl).mockResolvedValueOnce(retriedUrl);
    await loadThumbnail('C:/photos', 'cover.jpg', 0, 100);
    invalidateThumbnailKey('C:/photos', 'cover.jpg', '', 100, thumbnailUrl);
    const nativePath = 'C:\\photos\\cover.jpg';
    await expect(loadThumbnailByPath(nativePath, 600, 0, 100)).resolves.toBe(retriedUrl);

    invalidateThumbnailKey('C:/photos', 'cover.jpg', '', 100, thumbnailUrl);
    await expect(loadThumbnailByPath(nativePath, 600, 0, 100)).resolves.toBe(retriedUrl);
    expect(api.invoke).toHaveBeenCalledTimes(2);
  });

  test('an old-generation IPC response cannot repopulate a shared cache', async () => {
    const old = deferred();
    api.invoke.mockReturnValueOnce(old.promise).mockResolvedValue(thumbnailUrl);
    const pending = loadThumbnailByPath(imagePath);
    invalidate(null, { reason: 'cleared' });
    expect(await loadThumbnail('/photos', 'cover.jpg')).toBe(thumbnailUrl);
    old.resolve('thumbnail-protocol://stale.webp');

    expect(await pending).toBe('');
    expect(await loadThumbnailByPath(imagePath)).toBe(thumbnailUrl);
    expect(api.invoke).toHaveBeenCalledTimes(2);
  });

  test('a remount after cancellation requests a new thumbnail instead of joining the cancelled IPC', async () => {
    const cancelled = deferred();
    api.invoke.mockReturnValueOnce(cancelled.promise).mockResolvedValue(thumbnailUrl);
    const old = render(<Thumb absolutePath={imagePath} />);
    old.unmount();
    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith(CHANNELS.CANCEL_THUMBNAILS, [imagePath]));

    const { container } = render(<Thumb rootPath="/photos" relativePath="cover.jpg" />);
    await waitFor(() => expect(container.querySelector('img')).toHaveAttribute('src', thumbnailUrl));
    await act(async () => cancelled.resolve(null));
    expect(api.invoke.mock.calls.filter(([channel]) => channel === CHANNELS.GET_THUMBNAIL)).toHaveLength(2);
  });

  test('same-turn remounts are not cancelled, and different paths unmount in one IPC', async () => {
    const pending = deferred();
    api.invoke.mockImplementation((channel) => (
      channel === CHANNELS.CANCEL_THUMBNAILS ? Promise.resolve() : pending.promise
    ));
    const secondPath = '/photos/second.jpg';
    const view = render(<Thumb key="old" absolutePath={imagePath} />);
    view.rerender(<><Thumb key="new" absolutePath={imagePath} /><Thumb absolutePath={secondPath} /></>);
    await act(async () => {});
    expect(api.invoke.mock.calls.some(([channel]) => channel === CHANNELS.CANCEL_THUMBNAILS)).toBe(false);

    view.unmount();
    await waitFor(() => expect(api.invoke.mock.calls.filter(([channel]) => channel === CHANNELS.CANCEL_THUMBNAILS))
      .toEqual([[CHANNELS.CANCEL_THUMBNAILS, [imagePath, secondPath]]]));
    pending.resolve(null);
  });

  test('resolution invalidation reloads both mounted cards and ignores old Cos results', async () => {
    const oldCos = deferred();
    let resolution = 'old';
    api.invoke.mockImplementation((channel) => {
      if (channel === CHANNELS.COS_GET_MEDIA_PATH) return Promise.resolve(imagePath);
      if (channel === CHANNELS.COS_GET_MEDIA_THUMBNAIL && resolution === 'old') return oldCos.promise;
      return Promise.resolve(`thumbnail-protocol://${resolution}.webp`);
    });

    const { container } = render(cards());
    await waitFor(() => {
      expect(container.querySelector('img')?.getAttribute('src')).toBe('thumbnail-protocol://old.webp');
      expect(api.invoke).toHaveBeenCalledWith(CHANNELS.COS_GET_MEDIA_THUMBNAIL, 'cover');
    });

    resolution = 'new';
    act(() => invalidate(null, { reason: 'resolution-changed' }));
    await waitFor(() => expect([...container.querySelectorAll('img')].map((img) => img.getAttribute('src')))
      .toEqual(['thumbnail-protocol://new.webp', 'thumbnail-protocol://new.webp']));
    await act(async () => oldCos.resolve('thumbnail-protocol://stale.webp'));
    expect(container.querySelectorAll('[src="thumbnail-protocol://stale.webp"]')).toHaveLength(0);
  });
});

describe('disk thumbnail cache', () => {
  const { thumbnailService } = require('../../src/main/services/ThumbnailService');
  let dir;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch3-thumbnails-'));
    thumbnailService.cacheDir = path.join(dir, 'thumbnail-cache');
    thumbnailService.cacheDirReady = false;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('deduplicates before the async cache stat and treats stat failure as a miss', async () => {
    const webp = thumbnailService.generateCacheFilename(imagePath, 300, 300);
    await thumbnailService.ensureCacheDir();
    await fs.promises.writeFile(webp, 'cached');
    const cacheStat = deferred();
    const realStat = fs.promises.stat;
    const stat = jest.spyOn(fs.promises, 'stat').mockImplementation((file, ...args) => (
      file === webp ? cacheStat.promise : realStat(file, ...args)
    ));
    const generate = jest.spyOn(thumbnailService, 'processThumbnail').mockResolvedValue(null);

    const first = thumbnailService.generateThumbnail(imagePath);
    const second = thumbnailService.generateThumbnail(imagePath);
    expect(stat.mock.calls.filter(([file]) => file === webp)).toHaveLength(1);
    cacheStat.resolve(Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' })));
    await expect(Promise.all([first, second])).resolves.toEqual([null, null]);
    expect(generate).toHaveBeenCalledTimes(1);
  });

  test('versioned requests reuse disk cache but regenerate for a changed, even older, source mtime', async () => {
    const source = path.join(dir, 'cover.jpg');
    await sharp({ create: { width: 5, height: 5, channels: 3, background: 'red' } }).jpeg().toFile(source);
    const firstVersion = (await fs.promises.stat(source)).mtimeMs;
    const first = await thumbnailService.generateThumbnail(source, 300, 300, 0, firstVersion);
    expect(first).toMatch(/^thumbnail-protocol:/);
    await expect(thumbnailService.generateThumbnail(source, 300, 300, 0, firstVersion)).resolves.toBe(first);

    await sharp({ create: { width: 5, height: 5, channels: 3, background: 'blue' } }).jpeg().toFile(source);
    await fs.promises.utimes(source, new Date(1_000_000), new Date(1_000_000));
    const secondVersion = (await fs.promises.stat(source)).mtimeMs;
    const next = await thumbnailService.generateThumbnail(source, 300, 300, 0, secondVersion);
    expect(next).toMatch(/^thumbnail-protocol:/);
    expect(next).not.toBe(first);
    const { data } = await sharp(path.join(thumbnailService.cacheDir, next.split('://')[1])).raw().toBuffer({ resolveWithObject: true });
    expect(data[2]).toBeGreaterThan(data[0]);
  });

  test('the actual file size changes the cache identity even when an overwrite preserves mtime', async () => {
    const source = path.join(dir, 'cover.jpg');
    const timestamp = new Date(1_000_000);
    await sharp({ create: { width: 5, height: 5, channels: 3, background: 'red' } }).jpeg().toFile(source);
    await fs.promises.utimes(source, timestamp, timestamp);
    const stat = await fs.promises.stat(source);
    const first = await thumbnailService.generateThumbnail(source, 300, 300, 0, stat.mtimeMs, { size: stat.size });

    await sharp({ create: { width: 256, height: 32, channels: 3, background: 'blue' } }).jpeg().toFile(source);
    await fs.promises.utimes(source, timestamp, timestamp);
    const next = await thumbnailService.generateThumbnail(source, 300, 300, 0, stat.mtimeMs, { size: stat.size });
    expect(next).not.toBe(first);
    const data = await sharp(path.join(thumbnailService.cacheDir, next.split('://')[1])).raw().toBuffer();
    expect(data[2]).toBeGreaterThan(data[0]);
  });

  test('reuses a readable cache file when the source is offline', async () => {
    await thumbnailService.ensureCacheDir();
    const webp = thumbnailService.generateCacheFilename(imagePath, 300, 300);
    await fs.promises.writeFile(webp, 'cached');
    await expect(thumbnailService.generateThumbnail(imagePath))
      .resolves.toBe(`thumbnail-protocol://${path.basename(webp)}`);
  });

  test('a decoder retry replaces the corrupt WebP without touching a neighboring thumbnail', async () => {
    const source = path.join(dir, 'cover.jpg');
    await sharp({ create: { width: 5, height: 5, channels: 3, background: 'red' } }).jpeg().toFile(source);
    const failedUrl = await thumbnailService.generateThumbnail(source);
    const broken = path.join(thumbnailService.cacheDir, failedUrl.split('://')[1]);
    const neighboring = path.join(thumbnailService.cacheDir, 'untouched.webp');
    await fs.promises.writeFile(broken, 'nonempty corrupt WebP');
    await fs.promises.writeFile(neighboring, 'other thumbnail');

    const repaired = await thumbnailService.generateThumbnail(source, 300, 300, 0, undefined, { retryUrl: failedUrl });
    expect(repaired).not.toBe(failedUrl);
    expect((await sharp(broken).raw().toBuffer()).length).toBeGreaterThan(0);
    expect(await fs.promises.readFile(neighboring, 'utf8')).toBe('other thumbnail');
    await expect(thumbnailService.generateThumbnail(source, 300, 300, 0, undefined, { retryUrl: failedUrl }))
      .resolves.toBe(repaired);
  });

  test('idle cleanup observes a shared TTL and quota, and skips a recent scan', async () => {
    await thumbnailService.ensureCacheDir();
    const previewDir = path.join(thumbnailService.cacheDir, 'full-preview');
    await fs.promises.mkdir(previewDir);
    const expired = path.join(previewDir, 'expired.png');
    const old = path.join(previewDir, 'old.png');
    const recent = path.join(thumbnailService.cacheDir, 'recent.webp');
    await Promise.all([expired, old, recent].map((file) => fs.promises.writeFile(file, '12345')));
    const now = Date.now();
    await fs.promises.utimes(expired, new Date(now - 8 * 86400000), new Date(now - 8 * 86400000));
    await fs.promises.utimes(old, new Date(now - 60000), new Date(now - 60000));
    const limit = thumbnailService.MAX_CACHE_SIZE;
    thumbnailService.MAX_CACHE_SIZE = 8;
    jest.useFakeTimers();
    const cleanup = jest.spyOn(thumbnailService, 'runScheduledCleanup');
    try {
      thumbnailService.scheduleIdleCleanup();
      jest.advanceTimersByTime(44999);
      expect(cleanup).not.toHaveBeenCalled();
      expect(fs.existsSync(expired)).toBe(true);
      jest.advanceTimersByTime(1);
      await cleanup.mock.results[0].value;
      expect(fs.existsSync(expired)).toBe(false);
      expect(fs.existsSync(old)).toBe(false);
      expect(fs.existsSync(recent)).toBe(true);

      await fs.promises.writeFile(old, '12345');
      thumbnailService.scheduleIdleCleanup();
      jest.advanceTimersByTime(60000);
      await cleanup.mock.results[1].value;
      expect(fs.existsSync(old)).toBe(true);
    } finally {
      thumbnailService.MAX_CACHE_SIZE = limit;
    }
  });

  test.each([false, true])('reports unreadable cache paths without claiming success (nested: %s)', async (nested) => {
    await thumbnailService.ensureCacheDir();
    const { cacheDir } = thumbnailService;
    const unreadablePath = nested ? path.join(cacheDir, 'full-preview') : cacheDir;
    if (nested) await fs.promises.mkdir(unreadablePath);
    const target = path.join(cacheDir, 'cover.webp');
    await fs.promises.writeFile(target, 'encoded thumbnail');
    const readdir = fs.promises.readdir;
    jest.spyOn(fs.promises, 'readdir').mockImplementation((directory, ...args) => (
      directory === unreadablePath
        ? Promise.reject(Object.assign(new Error('permission denied'), { code: 'EACCES' }))
        : readdir(directory, ...args)
    ));
    jest.spyOn(console, 'error').mockImplementation(() => {});

    await expect(thumbnailService.clearCache()).resolves.toEqual({
      deletedCount: nested ? 1 : 0,
      failedCount: 1,
      partial: nested
    });
    expect(fs.existsSync(target)).toBe(!nested);
  });

  test('manual clear rejects both thumbnail and full-preview publications already in flight', async () => {
    const source = path.join(dir, 'photo.tiff');
    await sharp({ create: { width: 5, height: 5, channels: 3, background: 'red' } }).tiff().toFile(source);
    await thumbnailService.ensureCacheDir();
    const previewDir = path.join(thumbnailService.cacheDir, 'full-preview');
    const thumbnailStarted = deferred();
    const previewStarted = deferred();
    const resume = deferred();
    const encode = sharp.prototype.toFile;
    const encoding = jest.spyOn(sharp.prototype, 'toFile').mockImplementation(function (file) {
      (path.dirname(file) === previewDir ? previewStarted : thumbnailStarted).resolve();
      return resume.promise.then(() => encode.call(this, file));
    });
    const preview = resolveBrowserImage(source, previewDir, thumbnailService).catch(() => null);
    const thumbnail = thumbnailService.generateThumbnail(source);
    await Promise.all([thumbnailStarted.promise, previewStarted.promise]);
    try {
      await thumbnailService.clearCache();
    } finally {
      encoding.mockRestore();
      resume.resolve();
    }

    await expect(preview).resolves.toBeNull();
    await expect(thumbnail).resolves.toBeNull();
    await waitFor(() => expect(thumbnailService.getRuntimeStats().activeWorkers).toBe(0));
    expect(fs.readdirSync(thumbnailService.cacheDir)).toEqual(['full-preview']);
    expect(fs.readdirSync(previewDir)).toEqual([]);
    await expect(thumbnailService.generateThumbnail(source)).resolves.toMatch(/\.webp$/);
    await expect(resolveBrowserImage(source, previewDir, thumbnailService)).resolves.toMatch(/\.png$/);
  });
});
