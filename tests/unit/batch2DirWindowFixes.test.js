import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createDirectorySnapshotService } from '../../src/main/services/DirectorySnapshotService';
import { createFolderCoverService } from '../../src/main/services/FolderCoverService';
import App from '../../src/ui/App';
import FolderPage from '../../src/ui/features/folder/FolderPage';
import FolderCover from '../../src/ui/features/folder/FolderCover';
import { getDirectoryLevel, loadFolderCover, toFolderItems } from '../../src/ui/data/directory';
import { CHANNELS } from '../../src/ui/data/ipc';
import { createDirectoryLevelRequestV1 } from '../helpers/directoryContractFixtures';

const SOURCE = { sourceId: 'src_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', rootPath: '/batch2', label: '图库' };
const EMPTY_SNAPSHOT = { children: [], directMedia: [], facts: {} };

afterEach(() => {
  jest.restoreAllMocks();
  window.history.replaceState(null, '', '/');
  window.localStorage.clear();
});

test('an ordinary scan reuses the refreshed snapshot even if directory mtime did not change', async () => {
  let size = 10;
  const service = createDirectorySnapshotService({
    fsApi: {
      readdir: async () => ['cover.jpg'],
      stat: async (target) => ({ mtimeMs: 100, size, isDirectory: () => target === '/photos', isFile: () => target.endsWith('.jpg') })
    }
  });
  const locator = service.resolveDirectoryLocatorV1(createDirectoryLevelRequestV1());

  expect((await service.scanDirectorySnapshot(locator)).directMedia[0].size).toBe(10);
  size = 20;
  const refreshed = await service.scanDirectorySnapshot(locator, { useCache: false });
  expect(refreshed.directMedia[0].size).toBe(20);
  expect(await service.scanDirectorySnapshot(locator)).toBe(refreshed);
});

test('deep cover sampling skips names rejected by the portable path contract', async () => {
  const service = createFolderCoverService({
    fsApi: {
      readdir: async (dir) => dir === '/photos'
        ? [{ name: 'nested', isDirectory: () => true }]
        : ['X:bad.jpg', 'good.jpg'].map(name => ({
          name, isDirectory: () => false, isFile: () => true
        }))
    }
  });

  await expect(service.findCover('/photos')).resolves.toMatchObject({ samples: ['nested/good.jpg'] });
});

test('main-process cover cache expires and can clear one root without clearing another', async () => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(100);
  let name = 'old.jpg';
  const service = createFolderCoverService({
    fsApi: { readdir: async () => [{ name, isDirectory: () => false, isFile: () => true }] }
  });

  await service.findCover('/photos', 'nested');
  await service.findCover('/other', 'nested');
  name = 'new.jpg';
  service.clearCache('/photos');
  expect((await service.findCover('/photos', 'nested')).samples).toEqual(['nested/new.jpg']);
  expect((await service.findCover('/other', 'nested')).samples).toEqual(['nested/old.jpg']);
  now.mockReturnValue(60_100);
  expect((await service.findCover('/other', 'nested')).samples).toEqual(['nested/new.jpg']);
});

test('refreshing a registered source invalidates covers cached using only its root path', async () => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(100);
  let samples = ['album/old.jpg'];
  window.electronAPI = {
    invoke: jest.fn(async (channel) => channel === CHANNELS.GET_FOLDER_COVER_V1
      ? { samples }
      : { ok: true, data: EMPTY_SNAPSHOT })
  };
  const otherRoot = { rootPath: '/batch2-other' };

  await loadFolderCover({ rootPath: SOURCE.rootPath }, 'album');
  await loadFolderCover(otherRoot, 'album');
  samples = ['album/new.jpg'];
  await getDirectoryLevel(SOURCE, '', { forceRefresh: true });
  await expect(loadFolderCover({ rootPath: SOURCE.rootPath }, 'album')).resolves.toEqual(samples);
  await expect(loadFolderCover(otherRoot, 'album')).resolves.toEqual(['album/old.jpg']);
  now.mockReturnValue(60_100);
  await expect(loadFolderCover(otherRoot, 'album')).resolves.toEqual(samples);
});

test('an ephemeral browse URL opens its target without reading or writing the main tab session', async () => {
  const target = '父目录/套图 & 01';
  const params = new URLSearchParams({ sourceId: SOURCE.sourceId, relativePath: target, view: 'browse', session: 'ephemeral' });
  window.history.replaceState(null, '', `/#/browse?${params}`);
  const key = 'pav.tabs.v1';
  const mainSession = JSON.stringify({ tabs: [{ history: [{ kind: 'roots' }] }, { history: [{ kind: 'favorites' }] }] });
  window.localStorage.setItem(key, mainSession);
  const read = jest.spyOn(window.localStorage, 'getItem');
  const write = jest.spyOn(window.localStorage, 'setItem');
  const invoke = jest.fn(async (channel) => {
    if (channel === CHANNELS.LOAD_SOURCE_ROOTS_V1) return { ok: true, data: { sources: [SOURCE] } };
    if (channel === CHANNELS.GET_DIRECTORY_LEVEL_V1) return { ok: true, data: EMPTY_SNAPSHOT };
    return {};
  });
  window.electronAPI = { invoke };

  const { unmount } = render(<App />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith(CHANNELS.GET_DIRECTORY_LEVEL_V1,
    expect.objectContaining({ ref: { sourceId: SOURCE.sourceId, relativePath: target } })));
  expect(screen.getAllByRole('tab')).toHaveLength(1);
  expect(screen.getByRole('tab')).toHaveTextContent('套图 & 01');
  fireEvent(window, new Event('pagehide'));
  unmount();
  expect(read).not.toHaveBeenCalledWith(key);
  expect(write).not.toHaveBeenCalledWith(key, expect.anything());
});

function renderFolder({ searchQuery = '', viewMode = 'list', handlers = {} } = {}) {
  const invoke = jest.fn(async (channel, ...args) => {
    if (handlers[channel]) return handlers[channel](...args);
    if (channel === CHANNELS.GET_DIRECTORY_LEVEL_V1) {
      return { ok: true, data: {
        ...EMPTY_SNAPSHOT,
        directMedia: ['a.jpg', 'match-b.jpg', 'match-c.jpg'].map(name => ({ name, relativePath: name, size: 10, mtimeMs: 100 }))
      } };
    }
    if (channel === CHANNELS.LIST_DIRECTORY_FILES_V1) {
      return { success: true, files: [{ name: 'notes.txt', size: 100 }] };
    }
    return {};
  });
  const listeners = new Map();
  window.electronAPI = { invoke, on: (channel, listener) => {
    listeners.set(channel, listener);
    return () => listeners.delete(channel);
  } };
  render(<FolderPage source={SOURCE} relativePath="" viewMode={viewMode} searchQuery={searchQuery} />);
  return { invoke, listeners };
}

test('random view samples only the filtered images', async () => {
  renderFolder({ searchQuery: 'match' });
  await screen.findByText('match-b.jpg');
  jest.spyOn(Math, 'random').mockReturnValue(0.4);

  await act(async () => { fireEvent.keyDown(window, { key: 'r' }); });
  expect(screen.getByRole('dialog', { name: '大图查看器' })).toHaveTextContent('match-b.jpg');
});

test('random view leaves keyboard navigation enabled when search only matches non-images', async () => {
  const { invoke } = renderFolder({ searchQuery: 'notes' });
  await screen.findByText('notes.txt');

  expect(fireEvent.keyDown(window, { key: 'r' })).toBe(true);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.keyDown(window, { key: 'ArrowDown' });
  fireEvent.keyDown(window, { key: 'o' });
  expect(invoke).toHaveBeenCalledWith(CHANNELS.SHOW_IN_FOLDER, '/batch2/notes.txt');
});

test('late favorite loads and broadcasts cannot replace a newer favorite snapshot', async () => {
  let finishLoad;
  const pendingLoad = new Promise(resolve => { finishLoad = resolve; });
  const { listeners } = renderFolder({ handlers: { [CHANNELS.LOAD_FAVORITES]: () => pendingLoad } });
  const notify = listeners.get(CHANNELS.FAVORITES_UPDATED);
  await screen.findByText('a.jpg');
  act(() => notify({ version: 3, folders: [{ path: SOURCE.rootPath }] }));
  const expectFavorited = () => expect(screen.getByRole('button', { name: '收藏这个文件夹' })).toHaveAttribute('aria-pressed', 'true');
  expectFavorited();
  await act(async () => finishLoad({ version: 1, folders: [] }));
  expectFavorited();
  act(() => notify({ version: 2, folders: [] }));
  expectFavorited();
});

test('a mounted card replaces its old deep cover when directory refresh finds fewer samples', async () => {
  let samples = ['card/deep/old1.jpg', 'card/deep/old2.jpg', 'card/deep/old3.jpg'];
  const snapshot = {
    ...EMPTY_SNAPSHOT,
    revision: 'first',
    children: [{ name: 'card', ref: { relativePath: 'card' }, facts: { childDirectoryCount: 1 } }]
  };
  const invoke = jest.fn(async (channel, imagePath) => {
    if (channel === CHANNELS.GET_DIRECTORY_LEVEL_V1) return { ok: true, data: snapshot };
    if (channel === CHANNELS.GET_FOLDER_COVER_V1) return { samples };
    if (channel === CHANNELS.GET_THUMBNAIL) return `thumb:${imagePath}`;
    return {};
  });
  window.electronAPI = { invoke };
  const cover = () => <FolderCover item={toFolderItems(snapshot)[0]} rootPath={SOURCE.rootPath} />;
  const { rerender, container } = render(cover());
  await waitFor(() => expect(invoke).toHaveBeenCalledWith(CHANNELS.GET_THUMBNAIL, '/batch2/card/deep/old3.jpg', 0));

  samples = ['card/deep/new.jpg'];
  snapshot.revision = 'refreshed';
  await getDirectoryLevel(SOURCE, '', { forceRefresh: true });
  rerender(cover());
  await waitFor(() => expect(invoke).toHaveBeenCalledWith(CHANNELS.GET_THUMBNAIL, '/batch2/card/deep/new.jpg', 0));
  expect(container.querySelector('.collage')).toBeNull();
});
