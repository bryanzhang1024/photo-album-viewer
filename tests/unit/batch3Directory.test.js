import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { createDirectorySnapshotService } from '../../src/main/services/DirectorySnapshotService';
import FolderPage from '../../src/ui/features/folder/FolderPage';
import { CHANNELS } from '../../src/ui/data/ipc';
import {
  createDirectoryLevelRequestV1,
  createDirectorySnapshotV1,
  createRuntimeSourceV1
} from '../helpers/directoryContractFixtures';

const SOURCE = createRuntimeSourceV1({ rootPath: '/batch3' });

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function createScanner(readdir) {
  const stat = jest.fn(async (target) => ({
    mtimeMs: 100,
    size: 10,
    isDirectory: () => !target.endsWith('.jpg'),
    isFile: () => target.endsWith('.jpg')
  }));
  const service = createDirectorySnapshotService({ fsApi: { readdir, stat } });
  const locator = service.resolveDirectoryLocatorV1(createDirectoryLevelRequestV1());
  return { service, locator, stat };
}

test('concurrent compatible scans share one root stat and enumeration', async () => {
  const readdir = jest.fn(async () => ['one.jpg']);
  const { service, locator, stat } = createScanner(readdir);

  const first = service.scanDirectorySnapshot(locator);
  const second = service.scanDirectorySnapshot(locator, { concurrencyLimit: 5.9, useCache: true });
  const [snapshot, joined] = await Promise.all([first, second]);

  expect(readdir).toHaveBeenCalledTimes(1);
  expect(stat.mock.calls.filter(([target]) => target === locator.absolutePath)).toHaveLength(1);
  expect(second).toBe(first);
  expect(joined).toBe(snapshot);
  await expect(service.scanDirectorySnapshot(locator)).resolves.toBe(snapshot);
  expect(stat.mock.calls.filter(([target]) => target === locator.absolutePath)).toHaveLength(2);
  expect(readdir).toHaveBeenCalledTimes(1);
});

test('force refresh bypasses a pending scan and the older result cannot replace the refreshed cache', async () => {
  const started = deferred();
  const oldRead = deferred();
  const readdir = jest.fn()
    .mockImplementationOnce(() => {
      started.resolve();
      return oldRead.promise;
    })
    .mockResolvedValue(['new.jpg']);
  const { service, locator } = createScanner(readdir);

  const oldScan = service.scanDirectorySnapshot(locator);
  await started.promise;
  const refreshed = await service.scanDirectorySnapshot(locator, { useCache: false });
  const scanAfterRefresh = service.scanDirectorySnapshot(locator);
  oldRead.resolve(['old.jpg']);

  expect(refreshed.directMedia.map(({ name }) => name)).toEqual(['new.jpg']);
  expect((await oldScan).directMedia.map(({ name }) => name)).toEqual(['old.jpg']);
  await expect(scanAfterRefresh).resolves.toBe(refreshed);
  await expect(service.scanDirectorySnapshot(locator)).resolves.toBe(refreshed);
  expect(readdir).toHaveBeenCalledTimes(2);
});

test('a shared failed scan is removed so the next request can retry', async () => {
  const readdir = jest.fn()
    .mockRejectedValueOnce(Object.assign(new Error('permission denied'), { code: 'EACCES' }))
    .mockResolvedValue([]);
  const { service, locator } = createScanner(readdir);
  const replies = await Promise.allSettled([
    service.scanDirectorySnapshot(locator),
    service.scanDirectorySnapshot(locator)
  ]);

  expect(replies).toEqual(Array(2).fill({
    status: 'rejected',
    reason: expect.objectContaining({ code: 'EACCES', directoryStatus: 'unreadable' })
  }));
  await expect(service.scanDirectorySnapshot(locator)).resolves.toMatchObject({ status: 'ready' });
  expect(readdir).toHaveBeenCalledTimes(2);
});

test('scans keep different concurrency limits, directory paths and source refs separate', async () => {
  const readdir = jest.fn(async () => []);
  const { service, locator } = createScanner(readdir);
  const differentPath = service.resolveDirectoryLocatorV1(createDirectoryLevelRequestV1({
    runtimeSource: { rootPath: '/moved-photos' }
  }));
  const sourceId = 'src_22222222-2222-4222-8222-222222222222';
  const differentRef = service.resolveDirectoryLocatorV1(createDirectoryLevelRequestV1({
    runtimeSource: { sourceId },
    ref: { sourceId }
  }));

  const [, , moved, alias] = await Promise.all([
    service.scanDirectorySnapshot(locator, { concurrencyLimit: 1 }),
    service.scanDirectorySnapshot(locator, { concurrencyLimit: 2 }),
    service.scanDirectorySnapshot(differentPath, { concurrencyLimit: 1 }),
    service.scanDirectorySnapshot(differentRef, { concurrencyLimit: 1 })
  ]);

  expect(readdir).toHaveBeenCalledTimes(4);
  expect(moved.locator.absolutePath).toBe('/moved-photos');
  expect(alias.ref.sourceId).toBe(sourceId);
  await expect(service.scanDirectorySnapshot(differentPath)).resolves.toBe(moved);
  expect(readdir).toHaveBeenCalledTimes(4);
});

test('FolderPage only lists other files in list mode for non-empty folders, including refresh and watcher events', async () => {
  const snapshot = createDirectorySnapshotV1({
    locator: { absolutePath: SOURCE.rootPath },
    children: [],
    directMedia: [{ name: 'a.jpg', relativePath: 'a.jpg', size: 100, mtimeMs: 1000 }],
    facts: { directMediaCount: 1, childDirectoryCount: 0 }
  });
  const invoke = jest.fn(async (channel) => {
    if (channel === CHANNELS.GET_DIRECTORY_LEVEL_V1) return { ok: true, data: snapshot };
    if (channel === CHANNELS.LIST_DIRECTORY_FILES_V1) {
      return { success: true, files: [{ name: 'notes.txt', size: 100 }] };
    }
    return {};
  });
  const listeners = new Map();
  const originalAPI = window.electronAPI;
  window.electronAPI = {
    invoke,
    on(channel, listener) {
      listeners.set(channel, listener);
      return () => listeners.delete(channel);
    }
  };
  const folder = (viewMode) => <FolderPage source={SOURCE} relativePath="" viewMode={viewMode} />;
  const { rerender, unmount } = render(folder('grid'));
  const otherFileCalls = () => invoke.mock.calls.filter(([channel]) => channel === CHANNELS.LIST_DIRECTORY_FILES_V1);
  const refresh = () => window.dispatchEvent(new CustomEvent('pav:refresh'));
  const notify = () => {
    const [, watch] = invoke.mock.calls.find(([channel, request]) => channel === CHANNELS.WATCH_DIRECTORY_V1 && request.ref);
    listeners.get(CHANNELS.DIRECTORY_CHANGED_V1)({ ...watch.ref, paneId: watch.paneId, generation: watch.generation });
  };

  try {
    await act(async () => refresh());
    await act(async () => notify());
    expect(otherFileCalls()).toHaveLength(0);

    rerender(folder('list'));
    await screen.findByText('notes.txt');
    expect(otherFileCalls()).toEqual([[CHANNELS.LIST_DIRECTORY_FILES_V1, SOURCE.rootPath]]);
    await act(async () => refresh());
    expect(otherFileCalls()).toHaveLength(2);
    await act(async () => notify());
    expect(otherFileCalls()).toHaveLength(3);
    expect(screen.getByText('notes.txt')).toBeInTheDocument();
  } finally {
    unmount();
    window.electronAPI = originalAPI;
  }
});
