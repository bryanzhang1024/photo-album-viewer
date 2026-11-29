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

/** 异步缩略图：先占位，拿到 URL 后替换；加载失败淘汰该结果并重试一次。 */
export default function Thumb({ rootPath, relativePath, absolutePath = '', mtimeMs, lastModified, className = '' }) {
  const modifiedAt = Number.isFinite(mtimeMs) ? mtimeMs
    : Number.isFinite(lastModified) ? lastModified
    : lastModified instanceof Date ? lastModified.getTime()
    : typeof lastModified === 'string' ? Date.parse(lastModified) : undefined;
  const [src, setSrc] = useState('');
  const [retryCount, setRetryCount] = useState(0);
  const retriedRef = useRef(false);
  const generation = useSyncExternalStore(subscribeThumbnailCacheInvalidation, getThumbnailCacheGeneration);

  useEffect(() => {
    retriedRef.current = false;
    setRetryCount(0);
  }, [rootPath, relativePath, absolutePath, modifiedAt, generation]);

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
      ? loadThumbnailByPath(absolutePath, undefined, 0, modifiedAt)
      : loadThumbnail(rootPath, relativePath, 0, modifiedAt);
    loader
      .then((url) => {
        if (alive && generation === getThumbnailCacheGeneration()) setSrc(url || '');
      })
      .catch(() => {});
    return () => {
      alive = false;
      release();
    };
  }, [rootPath, relativePath, absolutePath, modifiedAt, retryCount, generation]);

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
        invalidateThumbnailKey(rootPath, relativePath, absolutePath, modifiedAt, src);
        setRetryCount((n) => n + 1);
      }}
    />
  );
}
