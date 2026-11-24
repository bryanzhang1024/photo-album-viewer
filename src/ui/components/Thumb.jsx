import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { resolvePortableRelativePath } from '../../common/path-codec';
import { FolderIcon } from '../icons';
import {
  loadThumbnail,
  loadThumbnailByPath,
  invalidateThumbnailKey,
  retainThumbnailPath,
  subscribeThumbnailCacheInvalidation,
  getThumbnailCacheGeneration
} from '../data/thumbnails';

/** 异步缩略图：先占位，拿到 URL 后替换；加载失败自动清缓存重试一次。 */
export default function Thumb({ rootPath, relativePath, absolutePath = '', className = '' }) {
  const [src, setSrc] = useState('');
  const [retryCount, setRetryCount] = useState(0);
  const retriedRef = useRef(false);
  const generation = useSyncExternalStore(subscribeThumbnailCacheInvalidation, getThumbnailCacheGeneration);

  useEffect(() => {
    retriedRef.current = false;
    setRetryCount(0);
  }, [rootPath, relativePath, absolutePath, generation]);

  useEffect(() => {
    let alive = true;
    setSrc('');
    let release;
    try {
      const path = absolutePath || (rootPath && relativePath && resolvePortableRelativePath(rootPath, relativePath));
      release = retainThumbnailPath(path);
    } catch {
      return undefined;
    }
    const loader = absolutePath
      ? loadThumbnailByPath(absolutePath)
      : loadThumbnail(rootPath, relativePath);
    loader
      .then((url) => {
        if (alive && generation === getThumbnailCacheGeneration()) setSrc(url || '');
      })
      .catch(() => {});
    return () => {
      alive = false;
      release();
    };
  }, [rootPath, relativePath, absolutePath, retryCount, generation]);

  if (!src) {
    return (
      <div className={`thumb thumb-empty ${className}`}>
        <FolderIcon />
      </div>
    );
  }
  return (
    <img
      className={`thumb ${className}`}
      src={src}
      alt=""
      loading="lazy"
      draggable={false}
      onError={() => {
        if (retriedRef.current) {
          setSrc('');
          return;
        }
        retriedRef.current = true;
        invalidateThumbnailKey(rootPath, relativePath, absolutePath);
        setRetryCount((n) => n + 1);
      }}
    />
  );
}
