import { useSyncExternalStore } from 'react';
import { invoke, CHANNELS, subscribe } from './ipc';
import { getFavoriteCosSetId } from '../../common/favorite-locator';

/** 文件夹与相簿共用路径去重；保留胜出记录的原始集合和身份，用于按 ID 修复。 */
function mergeFolderCollections(data) {
  if (!data || typeof data !== 'object') return data;
  const folders = Array.isArray(data.folders) ? data.folders : [];
  const albums = Array.isArray(data.albums) ? data.albums : [];
  if (folders.length === 0 && albums.length === 0) return data;

  const byPath = new Map();
  Object.entries({ folders, albums }).forEach(([collection, entries]) => {
    entries.forEach((entry) => {
      if (!entry || typeof entry.path !== 'string') return;
      const existing = byPath.get(entry.path)?.entry;
      if (!existing) {
        byPath.set(entry.path, { collection, entry });
        return;
      }
      const cosSetId = getFavoriteCosSetId(entry) || getFavoriteCosSetId(existing);
      const { identity: _otherIdentity, ...other } = existing;
      byPath.set(entry.path, { collection, entry: {
        ...other,
        ...entry,
        ...(cosSetId ? { cosSetId } : {}),
        imageCount: Math.max(existing.imageCount || 0, entry.imageCount || 0),
        previewImages: (entry.previewImages?.length || 0) >= (existing.previewImages?.length || 0)
          ? entry.previewImages
          : existing.previewImages,
        addedAt: Math.min(existing.addedAt || Number.MAX_SAFE_INTEGER, entry.addedAt || Number.MAX_SAFE_INTEGER)
      } });
    });
  });

  const merged = [...byPath.values()];
  return {
    ...data,
    folders: merged.filter(({ collection }) => collection === 'folders').map(({ entry }) => entry),
    albums: merged.filter(({ collection }) => collection === 'albums').map(({ entry }) => entry)
  };
}

export async function loadFavorites() {
  return mergeFolderCollections(await invoke(CHANNELS.LOAD_FAVORITES));
}

export async function persistFavorites(data, expectedVersion = data?.version) {
  const store = getFavoritesStore();
  const before = store.getSnapshot();
  const result = await invoke(CHANNELS.SAVE_FAVORITES, data, expectedVersion);
  if (result?.success) {
    if (result.data) store.apply(mergeFolderCollections(result.data), before);
    else await store.reload().catch(() => {});
  }
  return result;
}

export function inspectFavorites(options) {
  return invoke(CHANNELS.INSPECT_FAVORITES, options);
}

export function planFavoriteRepair(options) {
  return invoke(CHANNELS.PLAN_FAVORITE_REPAIR, options);
}

export function chooseFavoriteRepairLocation(kind) {
  return invoke(CHANNELS.CHOOSE_FAVORITE_REPAIR_LOCATION, kind);
}

export async function commitFavoriteRepair(request) {
  const result = await invoke(CHANNELS.COMMIT_FAVORITE_REPAIR, request);
  return result?.data ? { ...result, data: mergeFolderCollections(result.data) } : result;
}

export async function undoFavoriteRepair(request) {
  const result = await invoke(CHANNELS.UNDO_FAVORITE_REPAIR, request);
  return result?.data ? { ...result, data: mergeFolderCollections(result.data) } : result;
}

export function openFavoriteFolder(collection, id) {
  return invoke(CHANNELS.OPEN_FAVORITE_FOLDER, { collection, id });
}

function createFavoritesLookup(favorites) {
  const imagePaths = new Set((favorites?.images || []).map((item) => item?.path).filter(Boolean));
  const folderPaths = new Set([
    ...(favorites?.folders || []).map((item) => item?.path),
    ...(favorites?.albums || []).map((item) => item?.path)
  ].filter(Boolean));
  return { imagePaths, folderPaths };
}

function createFavoritesStore(bridge) {
  let snapshot = { data: null, lookup: createFavoritesLookup(null), error: false };
  let pendingRead;
  let unsubscribe;
  const listeners = new Set();

  const publish = (next) => {
    snapshot = next;
    listeners.forEach(listener => listener());
  };
  const apply = (data, before = snapshot) => {
    if (!data || typeof data !== 'object') return;
    const version = data.version ?? 0;
    const currentVersion = snapshot.data?.version ?? 0;
    if (version < currentVersion || (before !== snapshot && snapshot.data && version === currentVersion)) return;
    publish({ data, lookup: createFavoritesLookup(data), error: false });
  };
  const reload = () => {
    if (pendingRead) return pendingRead;
    if (snapshot.error) publish({ ...snapshot, error: false });
    const before = snapshot;
    pendingRead = loadFavorites().then((data) => {
      if (!data) throw new Error('读取收藏失败');
      apply(data, before);
      return snapshot.data;
    }).catch((error) => {
      if (snapshot === before && !snapshot.data) publish({ ...snapshot, error: true });
      throw error;
    }).finally(() => { pendingRead = null; });
    return pendingRead;
  };

  return {
    bridge,
    dispose: () => unsubscribe?.(),
    getSnapshot: () => snapshot,
    apply,
    reload,
    subscribe(listener) {
      listeners.add(listener);
      if (!unsubscribe) {
        // Keep listening for this renderer's lifetime, even between mounts or tab changes.
        unsubscribe = subscribe(CHANNELS.FAVORITES_UPDATED, (data) => apply(mergeFolderCollections(data)));
        if (!snapshot.data) reload().catch(() => {});
      }
      return () => listeners.delete(listener);
    }
  };
}

let favoritesStore;
function getFavoritesStore() {
  const bridge = window.electronAPI;
  if (!favoritesStore || favoritesStore.bridge !== bridge) {
    favoritesStore?.dispose();
    favoritesStore = createFavoritesStore(bridge);
  }
  return favoritesStore;
}

export function useFavoritesSnapshot() {
  const store = getFavoritesStore();
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

export function reloadFavorites() {
  return getFavoritesStore().reload();
}

export function applyFavorites(data) {
  getFavoritesStore().apply(data);
}

export function isImageFavorited(favorites, imagePath) {
  return Boolean(favorites?.images?.some((item) => item.path === imagePath));
}

async function saveWithRetry(buildNext, maxRetries = 3) {
  let favorites = getFavoritesStore().getSnapshot().data;
  for (let attempt = 0; attempt < maxRetries; attempt += 1) {
    favorites ??= await reloadFavorites();
    const { next, outcome } = buildNext(favorites);
    const result = await persistFavorites(next, favorites?.version);
    if (result?.success) {
      return outcome;
    }
    if (result?.conflict || result?.currentVersion !== undefined) {
      favorites = null;
      continue;
    }
    throw new Error(result?.error || '收藏保存失败');
  }
  throw new Error('收藏保存失败：版本冲突次数过多');
}

/** 切换单张图片收藏，写回同一份 favorites.json（遇并发版本冲突自动重读重试）。 */
export async function toggleImageFavorite(image, albumPath, albumName) {
  return saveWithRetry((favorites) => {
    const images = Array.isArray(favorites.images) ? favorites.images : [];
    const exists = images.some((item) => item.path === image.path);
    const nextImages = exists
      ? images.filter((item) => item.path !== image.path)
      : [...images, {
        id: globalThis.crypto.randomUUID(),
        path: image.path,
        name: image.name,
        size: image.size || 0,
        lastModified: image.lastModified || Date.now(),
        albumPath: albumPath || '',
        albumName: albumName || '',
        ...(image.cosSetId ? { cosSetId: image.cosSetId } : {}),
        addedAt: Date.now()
      }];
    return {
      next: { ...favorites, images: nextImages },
      outcome: !exists
    };
  });
}

/** 在 folders 与 albums 两个数组里按路径查找，二者视为同一身份。 */
function findFolderFavorite(favorites, folderPath) {
  if (!folderPath) return null;
  const inAlbums = (favorites?.albums || []).find((item) => item.path === folderPath);
  if (inAlbums) return inAlbums;
  return (favorites?.folders || []).find((item) => item.path === folderPath) || null;
}

export function isFolderFavorited(favorites, folderPath) {
  return Boolean(findFolderFavorite(favorites, folderPath));
}

export function findCosAlbumFavorite(favorites, albumPath, cosSetId) {
  return findFolderFavorite(favorites, albumPath) || (cosSetId
    ? [...(favorites?.albums || []), ...(favorites?.folders || [])]
      .find((entry) => getFavoriteCosSetId(entry) === cosSetId)
    : null);
}

/**
 * 切换文件夹/相簿收藏。Cos 套图额外提供 cosSetId，普通文件夹不需要。
 * kind 只影响分组展示：只有图片的目录用 'photoSet'，有子文件夹的用 'folder'。
 */
export async function toggleFolderFavorite(entry, { matchCosSetId = false } = {}) {
  return saveWithRetry((favorites) => {
    const cosSetId = getFavoriteCosSetId(entry);
    const existing = matchCosSetId
      ? findCosAlbumFavorite(favorites, entry.path, cosSetId)
      : findFolderFavorite(favorites, entry.path);
    const targetPath = existing?.path || entry.path;
    const folders = (favorites.folders || []).filter((item) => item.path !== targetPath);
    const albums = (favorites.albums || []).filter((item) => item.path !== targetPath);

    if (existing) {
      return {
        next: { ...favorites, folders, albums },
        outcome: false
      };
    }

    const kind = entry.kind === 'photoSet' ? 'photoSet' : 'folder';
    const record = {
      id: globalThis.crypto.randomUUID(),
      kind,
      path: entry.path,
      ...(cosSetId ? { cosSetId } : {}),
      name: entry.name,
      imageCount: entry.imageCount || 0,
      previewImages: entry.previewImages || [],
      previewImagePath: entry.previewImagePath || '',
      addedAt: Date.now()
    };
    const next = kind === 'photoSet'
      ? { ...favorites, folders, albums: [...albums, record] }
      : { ...favorites, albums, folders: [...folders, record] };
    return { next, outcome: true };
  });
}
