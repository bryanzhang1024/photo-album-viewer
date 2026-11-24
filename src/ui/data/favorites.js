import { invoke, CHANNELS } from './ipc';
import { getFavoriteCosSetId } from '../../common/favorite-locator';

/**
 * 收藏 identity 统一为「绝对路径」：folders 与 albums 两个数组里的同路径记录
 * 视为同一条收藏，kind 只用于分组展示，不参与身份判断。
 */
function mergeFolderCollections(data) {
  if (!data || typeof data !== 'object') return data;
  const folders = Array.isArray(data.folders) ? data.folders : [];
  const albums = Array.isArray(data.albums) ? data.albums : [];
  if (folders.length === 0 && albums.length === 0) return data;

  const byPath = new Map();
  [...folders, ...albums].forEach((entry) => {
    if (!entry || typeof entry.path !== 'string') return;
    const existing = byPath.get(entry.path);
    if (!existing) {
      byPath.set(entry.path, entry);
      return;
    }
    const cosSetId = getFavoriteCosSetId(entry) || getFavoriteCosSetId(existing);
    byPath.set(entry.path, {
      ...existing,
      ...entry,
      ...(cosSetId ? { cosSetId } : {}),
      imageCount: Math.max(existing.imageCount || 0, entry.imageCount || 0),
      previewImages: (entry.previewImages?.length || 0) >= (existing.previewImages?.length || 0)
        ? entry.previewImages
        : existing.previewImages,
      addedAt: Math.min(existing.addedAt || Number.MAX_SAFE_INTEGER, entry.addedAt || Number.MAX_SAFE_INTEGER)
    });
  });

  const merged = [...byPath.values()];
  const normalizedFolders = merged.filter((entry) => entry.kind === 'folder' || entry.kind === undefined);
  const normalizedAlbums = merged.filter((entry) => entry.kind === 'photoSet' || entry.kind === 'album');
  return {
    ...data,
    folders: normalizedFolders,
    albums: normalizedAlbums
  };
}

export async function loadFavorites() {
  return mergeFolderCollections(await invoke(CHANNELS.LOAD_FAVORITES));
}

export async function saveFavorites(data, expectedVersion = data?.version) {
  const result = await invoke(CHANNELS.SAVE_FAVORITES, data, expectedVersion);
  return Boolean(result?.success);
}

/** 订阅主进程推送的收藏变更（跨窗口、查看器与列表实时同步）。 */
export function subscribeFavorites(listener) {
  const api = typeof window !== 'undefined' ? window.electronAPI : null;
  if (typeof api?.on !== 'function' || typeof listener !== 'function') {
    return () => {};
  }
  const onUpdate = (payload) => {
    if (!payload || typeof payload !== 'object') return;
    listener(mergeFolderCollections(payload));
  };
  const off = api.on(CHANNELS.FAVORITES_UPDATED, onUpdate);
  return () => {
    if (typeof off === 'function') off();
    else api.removeListener?.(CHANNELS.FAVORITES_UPDATED, onUpdate);
  };
}

export function createFavoritesLookup(favorites) {
  const imagePaths = new Set((favorites?.images || []).map((item) => item?.path).filter(Boolean));
  const folderPaths = new Set([
    ...(favorites?.folders || []).map((item) => item?.path),
    ...(favorites?.albums || []).map((item) => item?.path)
  ].filter(Boolean));
  return { imagePaths, folderPaths };
}

export function isImageFavorited(favorites, imagePath) {
  return Boolean(favorites?.images?.some((item) => item.path === imagePath));
}

async function saveWithRetry(buildNext, maxRetries = 3) {
  for (let attempt = 0; attempt < maxRetries; attempt += 1) {
    const favorites = await loadFavorites();
    const { next, outcome } = buildNext(favorites);
    const result = await invoke(CHANNELS.SAVE_FAVORITES, next, favorites?.version);
    if (result?.success) {
      return outcome;
    }
    if (result?.conflict || result?.currentVersion !== undefined) {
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
        id: `image_${Date.now()}`,
        path: image.path,
        name: image.name,
        size: image.size || 0,
        lastModified: image.lastModified || Date.now(),
        albumPath: albumPath || '',
        albumName: albumName || '',
        addedAt: Date.now()
      }];
    return {
      next: { ...favorites, images: nextImages },
      outcome: !exists
    };
  });
}

/** 在 folders 与 albums 两个数组里按路径查找，二者视为同一身份。 */
export function findFolderFavorite(favorites, folderPath) {
  if (!folderPath) return null;
  const inAlbums = (favorites?.albums || []).find((item) => item.path === folderPath);
  if (inAlbums) return inAlbums;
  return (favorites?.folders || []).find((item) => item.path === folderPath) || null;
}

export function isFolderFavorited(favorites, folderPath) {
  return Boolean(findFolderFavorite(favorites, folderPath));
}

// 旧名字保留，行为改为跨两数组判断
export const isAlbumFavorited = isFolderFavorited;

/**
 * 切换文件夹/相簿收藏。Cos 套图额外提供 cosSetId，普通文件夹不需要。
 * kind 只影响分组展示：只有图片的目录用 'photoSet'，有子文件夹的用 'folder'。
 */
export async function toggleFolderFavorite(entry) {
  return saveWithRetry((favorites) => {
    const exists = isFolderFavorited(favorites, entry.path);
    const folders = (favorites.folders || []).filter((item) => item.path !== entry.path);
    const albums = (favorites.albums || []).filter((item) => item.path !== entry.path);

    if (exists) {
      return {
        next: { ...favorites, folders, albums },
        outcome: false
      };
    }

    const kind = entry.kind === 'photoSet' ? 'photoSet' : 'folder';
    const cosSetId = getFavoriteCosSetId(entry);
    const record = {
      id: `${kind}_${Date.now()}`,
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

export const toggleAlbumFavorite = toggleFolderFavorite;
