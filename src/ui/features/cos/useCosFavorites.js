import { useCallback, useState } from 'react';
import {
  useFavoritesSnapshot,
  findCosAlbumFavorite,
  setFolderFavorite,
  setImageFavorite
} from '../../data/favorites';

/**
 * Cos 页共用收藏状态：与文件夹页写同一份 favorites.json。
 * 照片按绝对路径；套图优先用稳定的 cosSetId。
 */
export default function useCosFavorites() {
  const { data: favorites, lookup } = useFavoritesSnapshot();
  const [favoriteNotice, setFavoriteNotice] = useState('');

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
    const liked = !isAlbumFavorited(entry.path, entry.cosSetId);
    setFavoriteNotice('');
    try {
      await setFolderFavorite(entry, liked, { matchCosSetId: true });
    } catch {
      setFavoriteNotice('未能保存收藏，请重试。');
    }
  }, [isAlbumFavorited]);
  const togglePhoto = useCallback(async (image, albumPath, albumName) => {
    if (!image?.path) return;
    const liked = !isPhotoFavorited(image.path);
    setFavoriteNotice('');
    try {
      await setImageFavorite(image, albumPath, albumName, liked);
    } catch {
      setFavoriteNotice('未能保存收藏，请重试。');
    }
  }, [isPhotoFavorited]);

  return { isAlbumFavorited, isPhotoFavorited, toggleAlbum, togglePhoto, favoriteNotice };
}
