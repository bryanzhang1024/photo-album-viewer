import React, { useCallback, useEffect, useMemo, useState } from 'react';
import PageHeader from '../../shell/PageHeader';
import useBreakpoint, { isNarrowBreakpoint } from '../../hooks/useBreakpoint';
import StatusBar from '../../shell/StatusBar';
import Thumb from '../../components/Thumb';
import GridCard from '../../components/GridCard';
import ImageViewer from '../../components/ImageViewer';
import { HeartIcon, GridIcon, ListIcon, FolderIcon } from '../../icons';
import { loadFavorites, subscribeFavorites } from '../../data/favorites';
import { invoke, CHANNELS } from '../../data/ipc';
import './favorites.css';

import { statusHint } from '../../data/shortcuts';
import { getRootPathFlavor } from '../../../common/path-codec';
import { hasFavoriteFolderLocation } from '../../../common/favorite-locator';

const STATUS_HINTS = statusHint('favorites');

function coverSamples(item) {
  if (Array.isArray(item.previewSamples) && item.previewSamples.length > 0) return item.previewSamples;
  if (Array.isArray(item.previewImages) && item.previewImages.length > 0) {
    return item.previewImages.map((preview) => preview.path).filter(Boolean);
  }
  return [];
}

/**
 * 收藏卡封面：用共用卡的封面槽。相簿/相册取单张，文件夹取最多 4 张拼贴；
 * 位置失效时保留占位与「位置不可用」角标（原样搬自旧 fav-cover）。
 */
function FavoriteCover({ samples, broken }) {
  const taken = samples.slice(0, 4);
  return (
    <>
      {taken.length === 0 ? (
        <div className="fav-noCover"><FolderIcon /></div>
      ) : (
        <div className={`collage${taken.length === 1 ? ' single' : ''}`}>
          {taken.map((sample) => (
            <div key={sample} className="fav-tile"><Thumb absolutePath={sample} /></div>
          ))}
        </div>
      )}
      {broken ? <span className="fav-broken">位置不可用</span> : null}
    </>
  );
}

function withAlbumDetails(image) {
  const imagePath = image.path || '';
  const isWindowsPath = getRootPathFlavor(imagePath) === 'win32';
  const portablePath = isWindowsPath
    ? imagePath.replace(/\\/g, '/')
    : imagePath;
  const separator = portablePath.lastIndexOf('/');
  const isDriveRoot = isWindowsPath && separator === 2;
  // Use the current image location; saved albumPath can be stale after source relocation.
  const albumPath = separator < 0
    ? image.albumPath
    : portablePath.slice(0, separator === 0 || isDriveRoot ? separator + 1 : separator);
  const directoryName = albumPath?.split('/').filter(Boolean).pop();
  return { ...image, albumPath, albumName: image.albumName || directoryName || albumPath };
}

export default function FavoritesPage({ onOpenFolder }) {
  const breakpoint = useBreakpoint();
  const compactHeader = isNarrowBreakpoint(breakpoint);
  const [data, setData] = useState(null);
  const [tab, setTab] = useState('folders');
  const [viewMode, setViewMode] = useState('grid');
  const [sortKey, setSortKey] = useState(() => window.localStorage.getItem('pav.favsort.field') || 'addedAt');
  const [sortDir, setSortDir] = useState(() => window.localStorage.getItem('pav.favsort.dir') || 'desc');
  const [error, setError] = useState('');
  const [viewerIndex, setViewerIndex] = useState(null);

  useEffect(() => {
    window.localStorage.setItem('pav.favsort.field', sortKey);
    window.localStorage.setItem('pav.favsort.dir', sortDir);
  }, [sortKey, sortDir]);

  useEffect(() => {
    const onViewMode = (event) => setViewMode(event.detail);
    window.addEventListener('pav:favorites-view-mode', onViewMode);
    return () => window.removeEventListener('pav:favorites-view-mode', onViewMode);
  }, []);

  const applyFavorites = useCallback((next) => {
    setData((current) => (next && (next.version ?? 0) >= (current?.version ?? 0) ? next : current));
  }, []);

  useEffect(() => {
    let alive = true;
    loadFavorites()
      .then((value) => { if (alive) applyFavorites(value); })
      .catch((reason) => { if (alive) setError(reason?.message || '读取收藏失败'); });
    const unsubscribe = subscribeFavorites(applyFavorites);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [applyFavorites]);

  const imageSortKey = sortKey === 'imageCount' ? 'addedAt' : sortKey;
  const compare = (field, left, right) => {
    const sign = sortDir === 'asc' ? 1 : -1;
    if (field === 'name') {
      return sign * String(left.name ?? '').localeCompare(String(right.name ?? ''), 'zh-Hans-CN', { numeric: true });
    }
    if (field === 'imageCount') {
      return sign * ((Number(left.imageCount) || 0) - (Number(right.imageCount) || 0));
    }
    return sign * ((Number(left.addedAt) || 0) - (Number(right.addedAt) || 0));
  };

  const folders = useMemo(() => {
    // loadFavorites 已按路径合并 folders/albums，这里不再分类，kind 只用于展示
    const items = [...(data?.folders || []), ...(data?.albums || [])];
    return items.sort((left, right) => compare(sortKey, left, right));
  }, [data, sortKey, sortDir]);

  const images = useMemo(
    () => (data?.images || []).slice().sort((left, right) => compare(imageSortKey, left, right)),
    [data, imageSortKey, sortDir]
  );

  // 收藏记录可能落在 folders 或 albums（kind 只影响分组），取消时按 id/路径在三组里都删。
  const removeItem = async (item) => {
    if (!data) return;
    const matches = (entry) => (item.id && entry.id === item.id) || entry.path === item.path;
    setError('');
    let snapshot = data;
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const next = {
          ...snapshot,
          folders: (snapshot.folders || []).filter((entry) => !matches(entry)),
          albums: (snapshot.albums || []).filter((entry) => !matches(entry)),
          images: (snapshot.images || []).filter((entry) => !matches(entry))
        };
        if (['folders', 'albums', 'images'].every((key) => next[key].length === (snapshot[key]?.length || 0))) return;
        const result = await invoke(CHANNELS.SAVE_FAVORITES, next, snapshot.version);
        if (result?.success) {
          applyFavorites(await loadFavorites());
          return;
        }
        if (!result?.conflict) throw new Error(result?.error || '取消收藏失败');
        snapshot = await loadFavorites();
        applyFavorites(snapshot);
      }
      setError('收藏已更新，请重试取消收藏');
    } catch (reason) {
      setError(reason?.message || '取消收藏失败');
    }
  };

  const onImageDeleted = ({ path }) => {
    setData((current) => {
      if (!current?.images?.some((image) => image.path === path)) return current;
      return { ...current, images: current.images.filter((image) => image.path !== path) };
    });
  };

  useEffect(() => {
    if (images.length === 0) setViewerIndex(null);
  }, [images.length]);

  const countText = data
    ? (tab === 'folders' ? `${folders.length} 个收藏` : `${images.length} 张图片`)
    : '读取中…';

  const openFolder = (item) => {
    if (!hasFavoriteFolderLocation(item)) return;
    onOpenFolder?.(item);
  };

  return (
    <>
      <PageHeader
        variant={compactHeader ? 'compact' : 'inline'}
        title={tab === 'folders' ? '文件夹收藏' : '图片收藏'}
        count={countText}
        controls={(
          <>
            <select className="ctrl-select" aria-label="排序" value={tab === 'folders' ? sortKey : imageSortKey}
              onChange={(event) => setSortKey(event.target.value)}>
              <option value="addedAt">收藏时间</option>
              <option value="name">名称</option>
              {tab === 'folders' ? <option value="imageCount">张数</option> : null}
            </select>
            <button
              className="icon-button"
              type="button"
              aria-label={sortDir === 'asc' ? '升序，点击改为降序' : '降序，点击改为升序'}
              aria-pressed={sortDir === 'desc'}
              onClick={() => setSortDir((value) => (value === 'asc' ? 'desc' : 'asc'))}
            >
              {sortDir === 'asc' ? '↑' : '↓'}
            </button>
            <div className="view-toggle">
              <button type="button" aria-label="网格视图" className={viewMode === 'grid' ? 'on' : ''}
                onClick={() => setViewMode('grid')}><GridIcon /></button>
              <button type="button" aria-label="列表视图" className={viewMode === 'list' ? 'on' : ''}
                onClick={() => setViewMode('list')}><ListIcon /></button>
            </div>
          </>
        )}
      />
      <div className="folder-body">
        <div className="fav-tabs">
          <button type="button" className={tab === 'folders' ? 'on' : ''} onClick={() => setTab('folders')}>
            文件夹 {data ? folders.length : ''}
          </button>
          <button type="button" className={tab === 'images' ? 'on' : ''} onClick={() => setTab('images')}>
            图片 {data ? images.length : ''}
          </button>
        </div>

        {error ? <div className="folder-state error">{error}</div> : null}

        {tab === 'folders' ? (
          folders.length === 0 ? (
            <div className="folder-state">
              <div>还没有收藏文件夹。</div>
              <div className="fav-hint">在文件夹页点头心形按钮，或在卡片上点心形，就会出现在这里。</div>
            </div>
          ) : viewMode === 'grid' ? (
            <div className="fav-scroll">
              <div className="card-grid">
                {folders.map((item) => {
                  const broken = !hasFavoriteFolderLocation(item);
                  const samples = coverSamples(item);
                  const single = item.kind === 'photoSet' || item.kind === 'album';
                  return (
                    <GridCard
                      key={item.id}
                      dataKey={item.id}
                      name={item.name}
                      meta={`文件夹${Number.isFinite(item.imageCount) ? ` · ${item.imageCount} 张` : ''}`}
                      cover={<FavoriteCover samples={single ? samples.slice(0, 1) : samples} broken={broken} />}
                      favorited
                      onToggleFavorite={() => removeItem(item)}
                      onClick={() => openFolder(item)}
                    />
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="fav-scroll">
              <div className="fav-list">
                <div className="fav-list-head">
                  <div>名称</div><div>类型</div><div>张数</div><div>收藏时间</div><div />
                </div>
                {folders.map((item) => (
                  <div className="fav-row" key={item.id} onDoubleClick={() => openFolder(item)}>
                    <div className="fav-row-name">
                      <FolderIcon />
                      <span>{item.name}</span>
                    </div>
                    <div>文件夹</div>
                    <div>{Number.isFinite(item.imageCount) ? item.imageCount : '—'}</div>
                    <div>{item.addedAt ? new Date(item.addedAt).toLocaleDateString('zh-CN') : '—'}</div>
                    <button className="fav-heart" type="button" aria-label="取消收藏"
                      onClick={() => removeItem(item)}>
                      <HeartIcon />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )
        ) : (
          images.length === 0 ? (
            <div className="folder-state">
              <div>还没有收藏图片。</div>
              <div className="fav-hint">在图片卡片或查看器里点心形按钮，就会出现在这里。</div>
            </div>
          ) : viewMode === 'grid' ? (
            <div className="fav-scroll">
              <div className="card-grid">
                {images.map((image, index) => (
                  <GridCard
                    key={image.id || image.path}
                    dataKey={image.id || image.path}
                    name={image.name}
                    meta={image.albumName || '图片'}
                    cover={image.path
                      ? <Thumb absolutePath={image.path} />
                      : <div className="fav-noCover"><FolderIcon /></div>}
                    favorited
                    onToggleFavorite={() => removeItem(image)}
                    onClick={() => setViewerIndex(index)}
                  />
                ))}
              </div>
            </div>
          ) : (
            <div className="fav-scroll">
              <div className="fav-list">
                <div className="fav-list-head">
                  <div>名称</div><div>类型</div><div>大小</div><div>收藏时间</div><div />
                </div>
                {images.map((image, index) => (
                  <div className="fav-row" key={image.id || image.path}
                    onDoubleClick={() => setViewerIndex(index)}>
                    <div className="fav-row-name">
                      {image.path ? <Thumb absolutePath={image.path} className="fav-row-thumb" /> : <FolderIcon />}
                      <span>{image.name}</span>
                    </div>
                    <div>{image.albumName || '图片'}</div>
                    <div>{Number.isFinite(image.size) && image.size > 0 ? `${Math.round(image.size / 1024)} KB` : '—'}</div>
                    <div>{image.addedAt ? new Date(image.addedAt).toLocaleDateString('zh-CN') : '—'}</div>
                    <button className="fav-heart" type="button" aria-label="取消收藏"
                      onClick={() => removeItem(image)}>
                      <HeartIcon />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )
        )}
      </div>
      <StatusBar left={countText} right={STATUS_HINTS} />
      {viewerIndex !== null && images.length > 0 ? (
        <ImageViewer
          images={images.map(withAlbumDetails)}
          initialIndex={viewerIndex}
          title="图片收藏"
          onClose={() => setViewerIndex(null)}
          onDeleted={onImageDeleted}
        />
      ) : null}
    </>
  );
}
