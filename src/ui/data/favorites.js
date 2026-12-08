import { useSyncExternalStore } from 'react';
import { invoke, CHANNELS, subscribe } from './ipc';
import { favoriteFolderDisplayKey, getFavoriteCosSetId } from '../../common/favorite-locator';

/** 合并同身份的目录收藏，不合并曾占用同一路径的不同 Cos 套图。 */
function mergeFolderCollections(data) {
  if (!data || typeof data !== 'object') return data;
  const folders = Array.isArray(data.folders) ? data.folders : [];
  const albums = Array.isArray(data.albums) ? data.albums : [];
  if (folders.length === 0 && albums.length === 0) return data;

  const byIdentity = new Map();
  Object.entries({ folders, albums }).forEach(([collection, entries]) => {
    entries.forEach((entry) => {
      if (!entry || typeof entry.path !== 'string') return;
      const key = favoriteFolderDisplayKey(entry);
      const existing = byIdentity.get(key)?.entry;
      if (!existing) {
        byIdentity.set(key, { collection, entry });
        return;
      }
      const { identity: _otherIdentity, ...other } = existing;
      byIdentity.set(key, { collection, entry: {
        ...other,
        ...entry,
        imageCount: Math.max(existing.imageCount || 0, entry.imageCount || 0),
        previewImages: (entry.previewImages?.length || 0) >= (existing.previewImages?.length || 0)
          ? entry.previewImages
          : existing.previewImages,
        addedAt: Math.min(existing.addedAt || Number.MAX_SAFE_INTEGER, entry.addedAt || Number.MAX_SAFE_INTEGER)
      } });
    });
  });

  const merged = [...byIdentity.values()];
  return {
    ...data,
    folders: merged.filter(({ collection }) => collection === 'folders').map(({ entry }) => entry),
    albums: merged.filter(({ collection }) => collection === 'albums').map(({ entry }) => entry)
  };
}

export async function loadFavorites() {
  return mergeFolderCollections(await invoke(CHANNELS.LOAD_FAVORITES));
}

export async function persistFavorites(data, expectedVersion = data?.version ?? null) {
  const store = getFavoritesStore();
  const before = store.getSnapshot();
  const { broadcastSeq: _sequence, ...payload } = data;
  const result = await invoke(CHANNELS.SAVE_FAVORITES, payload, expectedVersion);
  if (result?.success) {
    if (result.data) store.apply(mergeFolderCollections(result.data), before);
    else await store.reload().catch(() => {});
  }
  if (result?.conflict && result.currentData) {
    store.apply(mergeFolderCollections(result.currentData), before);
    return { ...result, currentData: store.getSnapshot().data };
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
    // Disk versions may go backwards when a backup is restored. Only the
    // main process's publication order can make a snapshot stale.
    const currentSeq = snapshot.data?.broadcastSeq ?? -1;
    const seq = data.broadcastSeq ?? -1;
    if (seq < currentSeq || (seq === currentSeq && before !== snapshot)) return;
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
        unsubscribe = subscribe(CHANNELS.FAVORITES_UPDATED, (data) => {
          // Legacy payloads lack a publication sequence.
          if (data?.broadcastSeq === undefined && (data?.version ?? 0) < (snapshot.data?.version ?? 0)) return;
          apply(mergeFolderCollections(data));
        });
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
    const next = buildNext(favorites);
    const result = await persistFavorites(next, favorites?.version);
    if (result?.success) {
      return;
    }
    if (result?.conflict || result?.currentVersion !== undefined) {
      favorites = result.currentData ?? null;
      continue;
    }
    throw new Error(result?.error || '收藏保存失败');
  }
  throw new Error('收藏保存失败：版本冲突次数过多');
}

/** 写入点击时确定的意图；版本冲突重试不会改变添加/取消的方向。 */
export function setImageFavorite(image, albumPath, albumName, liked) {
  return saveWithRetry((favorites) => {
    const images = Array.isArray(favorites.images) ? favorites.images : [];
    if (!liked) return { ...favorites, images: images.filter((item) => item.path !== image.path) };
    if (images.some((item) => item.path === image.path)) return favorites;
    return { ...favorites, images: [...images, {
      id: globalThis.crypto.randomUUID(),
      path: image.path,
      name: image.name,
      size: image.size || 0,
      lastModified: image.lastModified || Date.now(),
      albumPath: albumPath || '',
      albumName: albumName || '',
      ...(image.cosSetId ? { cosSetId: image.cosSetId } : {}),
      addedAt: Date.now()
    }] };
  });
}

function folderFavorites(favorites) {
  return [...(favorites?.albums || []), ...(favorites?.folders || [])];
}

export function isFolderFavorited(favorites, folderPath) {
  return Boolean(folderPath && folderFavorites(favorites).some((item) => item.path === folderPath));
}

export function findCosAlbumFavorite(favorites, albumPath, cosSetId) {
  const entries = folderFavorites(favorites);
  if (!cosSetId) return entries.find((item) => item.path === albumPath) || null;

  const exact = entries.find((item) => getFavoriteCosSetId(item) === cosSetId);
  if (exact) return exact;
  const samePath = entries.filter((item) => item.path === albumPath);
  // Older records have no stable ID. Fall back only when no identified
  // favorite already claims that directory.
  return samePath.some(getFavoriteCosSetId) ? null : samePath[0] || null;
}

export function setFolderFavorite(entry, liked, { matchCosSetId = false } = {}) {
  const cosSetId = getFavoriteCosSetId(entry);
  return saveWithRetry((favorites) => {
    const existing = matchCosSetId
      ? findCosAlbumFavorite(favorites, entry.path, cosSetId)
      : folderFavorites(favorites).find((item) => item.path === entry.path);
    const folders = favorites.folders || [];
    const albums = favorites.albums || [];

    if (!liked) {
      if (!existing) return favorites;
      const matchedId = matchCosSetId ? getFavoriteCosSetId(existing) : null;
      const keep = (item) => {
        if (matchedId) return getFavoriteCosSetId(item) !== matchedId;
        if (item.path !== existing.path) return true;
        return Boolean(matchCosSetId && cosSetId && getFavoriteCosSetId(item));
      };
      return { ...favorites, folders: folders.filter(keep), albums: albums.filter(keep) };
    }

    if (existing) return favorites;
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
    return kind === 'photoSet'
      ? { ...favorites, albums: [...albums, record] }
      : { ...favorites, folders: [...folders, record] };
  });
}
