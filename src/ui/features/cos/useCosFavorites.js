import { useCallback } from 'react';
import {
  useFavoritesSnapshot,
  findCosAlbumFavorite,
  toggleFolderFavorite,
  toggleImageFavorite
} from '../../data/favorites';

/**
 * Cos 页共用收藏状态：与文件夹页写同一份 favorites.json。
 * 照片按绝对路径；套图按路径优先，索引尚未跟上重连位置时用 cosSetId 找到收藏。
 */
export default function useCosFavorites() {
  const { data: favorites, lookup } = useFavoritesSnapshot();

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
    } catch (error) {
      console.warn('收藏失败:', error?.message);
    }
  }, []);
  const togglePhoto = useCallback(async (image, albumPath, albumName) => {
    if (!image?.path) return;
    try {
      await toggleImageFavorite(image, albumPath, albumName);
    } catch (error) {
      console.warn('收藏失败:', error?.message);
    }
  }, []);

  return { isAlbumFavorited, isPhotoFavorited, toggleAlbum, togglePhoto };
}
