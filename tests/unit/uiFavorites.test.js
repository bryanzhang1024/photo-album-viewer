import {
  loadFavorites,
  isFolderFavorited,
  setFolderFavorite,
  isImageFavorited
} from '../../src/ui/data/favorites';
import { act, renderHook } from '@testing-library/react';
import useCosFavorites from '../../src/ui/features/cos/useCosFavorites';
import { setFavoriteEntry } from '../../src/ui/features/cos/cardItems';

function installMock(initial) {
  const state = { data: JSON.parse(JSON.stringify(initial)) };
  const calls = [];
  window.electronAPI = {
    invoke: jest.fn(async (channel, payload) => {
      calls.push([channel, payload]);
      if (channel === 'load-favorites') return JSON.parse(JSON.stringify(state.data));
      if (channel === 'save-favorites') {
        state.data = JSON.parse(JSON.stringify(payload));
        return { success: true };
      }
      return { ok: true, data: {} };
    })
  };
  return { state, calls };
}

describe('收藏 · 统一身份', () => {
  test('收藏 Cos 套图时保存目录身份和独立的 Cos 套图定位', async () => {
    const { state } = installMock({ folders: [], albums: [], images: [] });
    const { result } = renderHook(() => useCosFavorites());
    const entry = setFavoriteEntry({
      id: 'set-1',
      displayName: 'Cos 套图',
      favoriteTargets: [{ path: '/Cos/set' }]
    });

    await act(async () => result.current.toggleAlbum(entry));

    expect(state.data.albums).toEqual([
      expect.objectContaining({ path: '/Cos/set', kind: 'photoSet', cosSetId: 'set-1' })
    ]);
    expect(result.current.isAlbumFavorited('/Cos/set')).toBe(true);
    await act(async () => result.current.toggleAlbum(entry));
    expect(state.data.albums).toEqual([]);
  });

  test('旧数据里 folders 与 albums 同路径的重复记录会合并成一条', async () => {
    installMock({
      folders: [{ path: '/A/x', name: 'x', kind: 'folder', imageCount: 3, addedAt: 2 }],
      albums: [{ path: '/A/x', name: 'x', kind: 'photoSet', imageCount: 5, previewImages: [], addedAt: 1 }],
      images: []
    });

    const favorites = await loadFavorites();
    const all = [...favorites.folders, ...favorites.albums].filter((item) => item.path === '/A/x');
    expect(all).toHaveLength(1);
    expect(all[0].imageCount).toBe(5);
  });

  test('身份只看路径：不管记录落在 folders 还是 albums，都算已收藏', async () => {
    installMock({ folders: [{ path: '/A/x', name: 'x', kind: 'folder' }], albums: [], images: [] });
    const favorites = await loadFavorites();
    expect(isFolderFavorited(favorites, '/A/x')).toBe(true);
    expect(isFolderFavorited(favorites, '/A/y')).toBe(false);
  });

  test('收藏一个文件夹后再取消，两个数组都会被清掉', async () => {
    const { state } = installMock({ folders: [], albums: [], images: [] });
    await setFolderFavorite({ path: '/A/x', name: 'x', kind: 'folder', imageCount: 3 }, true);
    expect(state.data.folders.map((item) => item.path)).toEqual(['/A/x']);

    await setFolderFavorite({ path: '/A/x', name: 'x', kind: 'folder', imageCount: 3 }, false);
    expect(state.data.folders).toHaveLength(0);
    expect(state.data.albums).toHaveLength(0);
  });

  test('内容类型变化不丢收藏：相簿变成普通文件夹后再切一次仍是取消，不会出现两条', async () => {
    const { state } = installMock({ folders: [], albums: [], images: [] });
    await setFolderFavorite({ path: '/A/x', name: 'x', kind: 'photoSet', imageCount: 3 }, true);
    expect(state.data.albums).toHaveLength(1);

    // 目录里加了子文件夹，内容类型变了，但路径没变
    const favorites = await loadFavorites();
    expect(isFolderFavorited(favorites, '/A/x')).toBe(true);

    await setFolderFavorite({ path: '/A/x', name: 'x', kind: 'folder', imageCount: 3 }, false);
    expect(state.data.albums).toHaveLength(0);
    expect(state.data.folders).toHaveLength(0);
  });

  test('图片收藏仍按路径判断', async () => {
    installMock({ folders: [], albums: [], images: [{ path: '/A/x/1.jpg', name: '1.jpg' }] });
    const favorites = await loadFavorites();
    expect(isImageFavorited(favorites, '/A/x/1.jpg')).toBe(true);
    expect(isImageFavorited(favorites, '/A/x/2.jpg')).toBe(false);
  });
});

test('新收藏使用 UUID，旧记录的 ID 不变', async () => {
  const legacy = { id: 'folder_123', path: '/A/x', kind: 'folder' };
  const { state } = installMock({ folders: [legacy], albums: [], images: [] });
  await setFolderFavorite({ path: '/A/y', kind: 'folder' }, true);
  expect(state.data.folders[0]).toEqual(legacy);
  expect(state.data.folders[1].id).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i);
});

test('Cos 套图在重连广播后跟随收藏地址，索引尚未刷新也能取消收藏', async () => {
  const { state } = installMock({ folders: [], albums: [], images: [], version: 1 });
  let onUpdate;
  window.electronAPI.on = jest.fn((_channel, listener) => { onUpdate = listener; });
  const { result } = renderHook(() => useCosFavorites());
  const entry = { path: '/old/set', cosSetId: 'set-1', kind: 'photoSet' };
  await act(async () => {
    state.data = {
      ...state.data,
      version: 2,
      albums: [{ ...entry, path: '/new/set', id: 'legacy', addedAt: 4 }]
    };
    onUpdate(state.data);
  });

  expect(result.current.isAlbumFavorited(entry.path, entry.cosSetId)).toBe(true);
  await act(async () => result.current.toggleAlbum(entry));
  expect(state.data.albums).toEqual([]);
});

test('two windows adding the same photo keep the original add intent on conflict', async () => {
  const empty = { folders: [], albums: [], images: [], version: 1 };
  const photo = { path: '/A/new.jpg', name: 'new.jpg' };
  const otherWindowRecord = { ...photo, id: 'other-window' };
  const { state } = installMock(empty);
  const save = window.electronAPI.invoke.getMockImplementation();
  window.electronAPI.invoke.mockImplementation(async (channel, payload, version) => {
    if (channel === 'save-favorites' && version === 1) {
      state.data = { ...empty, version: 2, images: [otherWindowRecord] };
      return { success: false, conflict: true, currentVersion: 2 };
    }
    return save(channel, payload);
  });
  const { result } = renderHook(() => useCosFavorites());
  await act(async () => result.current.togglePhoto(photo, '/A', 'A'));
  expect(state.data.images).toEqual([otherWindowRecord]);
});

test('a same-version restore replays the pending add on the returned snapshot', async () => {
  const empty = { folders: [], albums: [], images: [], version: 4, contentRevision: 'original' };
  const restored = { path: '/A/from-backup.jpg', id: 'restored' };
  const currentData = { ...empty, contentRevision: 'restored', images: [restored] };
  const photo = { path: '/A/new.jpg', name: 'new.jpg' };
  const { state } = installMock(empty);
  const save = window.electronAPI.invoke.getMockImplementation();
  const attemptedRevisions = [];
  window.electronAPI.invoke.mockImplementation(async (channel, payload) => {
    if (channel === 'save-favorites') {
      attemptedRevisions.push(payload.contentRevision);
      if (payload.contentRevision === 'original') {
        return { success: false, conflict: true, currentVersion: 4, currentData };
      }
    }
    return save(channel, payload);
  });
  const { result } = renderHook(() => useCosFavorites());
  await act(async () => result.current.togglePhoto(photo, '/A', 'A'));
  expect(attemptedRevisions).toEqual(['original', 'restored']);
  expect(state.data.images.map(item => item.path)).toEqual([restored.path, photo.path]);
});

test('a lower disk version with a newer broadcast sequence allows subsequent additions and removals', async () => {
  const { state } = installMock({ folders: [], albums: [], images: [], version: 12, broadcastSeq: 4 });
  let emit;
  window.electronAPI.on = (_channel, listener) => { emit = listener; };
  const save = window.electronAPI.invoke.getMockImplementation();
  window.electronAPI.invoke.mockImplementation(async (channel, payload, expectedVersion) => {
    if (channel !== 'save-favorites') return save(channel, payload);
    if (state.data.version !== expectedVersion) return { conflict: true, currentVersion: state.data.version };
    state.data = { ...payload, version: expectedVersion + 1, broadcastSeq: state.data.broadcastSeq + 1 };
    emit(state.data);
    return { success: true, data: state.data };
  });
  const restored = { path: '/A/restored.jpg', id: 'from-backup' };
  const photo = { path: '/A/new.jpg', name: 'new.jpg' };
  const { result } = renderHook(() => useCosFavorites());
  await act(async () => {
    state.data = { ...state.data, version: 2, broadcastSeq: 5, images: [restored] };
    emit(state.data);
    emit({ ...state.data, version: 12, broadcastSeq: 4, images: [] });
  });
  expect(result.current.isPhotoFavorited(restored.path)).toBe(true);
  await act(async () => result.current.togglePhoto(photo, '/A', 'A'));
  expect(state.data.images.map(item => item.path)).toEqual([restored.path, photo.path]);
  await act(async () => result.current.togglePhoto(restored, '/A', 'A'));
  expect(state.data.images.map(item => item.path)).toEqual([photo.path]);
});

test('a new Cos set at a reused directory neither inherits nor removes the old set favorite', async () => {
  const old = { id: 'favorite-1', cosSetId: 'old-set', path: '/A/set', kind: 'photoSet' };
  const entry = { cosSetId: 'new-set', path: old.path, kind: old.kind };
  const { state } = installMock({ folders: [], albums: [old], images: [], version: 1 });
  const { result } = renderHook(() => useCosFavorites());
  await act(async () => {});
  expect(result.current.isAlbumFavorited(entry.path, entry.cosSetId)).toBe(false);
  await act(async () => result.current.toggleAlbum(entry));
  expect(state.data.albums.map(item => item.cosSetId)).toEqual(['old-set', 'new-set']);
  await act(async () => result.current.toggleAlbum(entry));
  expect(state.data.albums).toEqual([old]);
});

test('Cos favorite write failures are exposed to the page as an operation message', async () => {
  installMock({ folders: [], albums: [], images: [] });
  const save = window.electronAPI.invoke.getMockImplementation();
  window.electronAPI.invoke.mockImplementation((channel, ...args) => (
    channel === 'save-favorites' ? Promise.reject(new Error('EACCES')) : save(channel, ...args)
  ));
  const { result } = renderHook(() => useCosFavorites());
  await act(async () => result.current.toggleAlbum({ path: '/A/set', cosSetId: 'set' }));
  expect(result.current.favoriteNotice).toBe('未能保存收藏，请重试。');
});
