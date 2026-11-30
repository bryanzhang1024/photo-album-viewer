import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  loadFavorites,
  subscribeFavorites,
  createFavoritesLookup,
  findCosAlbumFavorite,
  toggleFolderFavorite,
  toggleImageFavorite
} from '../../data/favorites';

/**
 * Cos 页共用收藏状态：与文件夹页写同一份 favorites.json。
 * 照片按绝对路径；套图按路径优先，索引尚未跟上重连位置时用 cosSetId 找到收藏。
 */
export default function useCosFavorites() {
  const [favorites, setFavorites] = useState(null);

  const applyFavorites = useCallback((next) => {
    setFavorites((current) => (next && (next.version ?? 0) >= (current?.version ?? 0) ? next : current));
  }, []);

  const reload = useCallback(async () => {
    try {
      applyFavorites(await loadFavorites());
    } catch (_error) {
      // 收藏读取失败时按未收藏显示，不阻塞浏览
    }
  }, [applyFavorites]);

  useEffect(() => {
    let alive = true;
    loadFavorites()
      .then((data) => { if (alive) applyFavorites(data); })
      .catch(() => {});
    const unsubscribe = subscribeFavorites((next) => {
      if (alive) applyFavorites(next);
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [applyFavorites]);

  const lookup = useMemo(() => createFavoritesLookup(favorites), [favorites]);

  const isAlbumFavorited = useCallback(
    (albumPath, cosSetId) => Boolean(findCosAlbumFavorite(favorites, albumPath, cosSetId)),
    [favorites]
  );
  const isPhotoFavorited = useCallback(
    (imagePath) => Boolean(imagePath && lookup.imagePaths.has(imagePath)),
    [lookup]
  );
  const toggleAlbum = useCallback(async (entry) => {
    if (!entry?.path) return;
    try {
      await toggleFolderFavorite(entry, { matchCosSetId: true });
      await reload();
    } catch (error) {
      console.warn('收藏失败:', error?.message);
    }
  }, [reload]);
  const togglePhoto = useCallback(async (image, albumPath, albumName) => {
    if (!image?.path) return;
    try {
      await toggleImageFavorite(image, albumPath, albumName);
      await reload();
    } catch (error) {
      console.warn('收藏失败:', error?.message);
    }
  }, [reload]);

  return { favorites, isAlbumFavorited, isPhotoFavorited, toggleAlbum, togglePhoto, reload };
}
