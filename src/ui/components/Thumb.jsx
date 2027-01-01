import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { resolvePortableRelativePath } from '../../common/path-codec';
import { FolderIcon } from '../icons';
import { loadImageVersion } from '../data/album';
import {
  loadThumbnail,
  loadThumbnailByPath,
  invalidateThumbnailKey,
  retainThumbnailPath,
  subscribeThumbnailCacheInvalidation,
  getThumbnailCacheGeneration,
  peekThumbnail,
  peekThumbnailByPath,
  peekLatestThumbnailByPath
} from '../data/thumbnails';

function resolveInitialSrc({ rootPath, relativePath, absolutePath, modifiedAt, size, coverRevision, retryUrl, maxEdge }) {
  if (retryUrl) return '';
  try {
    const exact = absolutePath
      ? peekThumbnailByPath(absolutePath, modifiedAt, { size, maxEdge })
      : peekThumbnail(rootPath, relativePath, modifiedAt, { size, maxEdge });
    if (exact || coverRevision === undefined) return exact;
    const path = absolutePath || (rootPath && relativePath && resolvePortableRelativePath(rootPath, relativePath));
    return peekLatestThumbnailByPath(path);
  } catch {
    return '';
  }
}

/** 异步缩略图：先占位，拿到 URL 后替换；加载失败淘汰该结果并重试一次。 */
export default function Thumb({
  rootPath, relativePath, absolutePath = '', mtimeMs, lastModified, size, coverRevision, className = '',
  maxEdge, priority = 0, fastScrolling = false, deferMs = 0
}) {
  const modifiedAt = Number.isFinite(mtimeMs) ? mtimeMs
    : Number.isFinite(lastModified) ? lastModified
    : lastModified instanceof Date ? lastModified.getTime()
    : typeof lastModified === 'string' ? Date.parse(lastModified) : undefined;
  const [src, setSrc] = useState(() => resolveInitialSrc({ rootPath, relativePath, absolutePath, modifiedAt, size, coverRevision, retryUrl: '', maxEdge }));
  const [retryUrl, setRetryUrl] = useState('');
  const retriedRef = useRef(false);
  const versionRef = useRef(null);
  const generation = useSyncExternalStore(subscribeThumbnailCacheInvalidation, getThumbnailCacheGeneration);

  useEffect(() => {
    retriedRef.current = false;
    setRetryUrl('');
  }, [rootPath, relativePath, absolutePath, modifiedAt, size, maxEdge, coverRevision, generation]);

  useEffect(() => {
    let alive = true;
    const initial = resolveInitialSrc({ rootPath, relativePath, absolutePath, modifiedAt, size, maxEdge, coverRevision, retryUrl });
    setSrc(initial);
    let path;
    try {
      path = absolutePath || (rootPath && relativePath && resolvePortableRelativePath(rootPath, relativePath));
    } catch {
      return undefined;
    }
    if (!path) return undefined;
    const release = retainThumbnailPath(path);
    const load = (version) => {
      if (!alive || generation !== getThumbnailCacheGeneration()) return;
      const resolvedMtime = version?.mtimeMs ?? modifiedAt;
      const resolvedSize = version?.size ?? size;
      versionRef.current = { mtimeMs: resolvedMtime, size: resolvedSize };
      const options = {
        ...(Number.isFinite(resolvedSize) ? { size: resolvedSize } : {}),
        ...(Number.isFinite(maxEdge) ? { maxEdge } : {}),
        ...(retryUrl ? { retryUrl } : {})
      };
      const requestOptions = Object.keys(options).length ? options : undefined;
      const loader = absolutePath
        ? loadThumbnailByPath(absolutePath, undefined, priority, resolvedMtime, requestOptions)
        : loadThumbnail(rootPath, relativePath, priority, resolvedMtime, requestOptions);
      loader
        .then((url) => {
          if (alive && generation === getThumbnailCacheGeneration()) setSrc(url || '');
        })
        .catch(() => {});
    };
    const request = () => {
      if (coverRevision !== undefined) loadImageVersion(path).then(load);
      else load();
    };
    const delay = initial ? 0 : fastScrolling ? 85 : Math.max(deferMs, priority > 0 ? 60 : 0);
    const timer = delay ? setTimeout(request, delay) : (request(), null);
    return () => {
      if (timer) clearTimeout(timer);
      alive = false;
      release();
    };
  }, [rootPath, relativePath, absolutePath, modifiedAt, size, maxEdge, priority, fastScrolling, coverRevision, retryUrl, generation]);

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
      draggable={false}
      onError={() => {
        if (retriedRef.current) {
          setSrc('');
          return;
        }
        retriedRef.current = true;
        const version = versionRef.current;
        invalidateThumbnailKey(rootPath, relativePath, absolutePath, version?.mtimeMs, src, version?.size, maxEdge);
        setRetryUrl(src);
      }}
    />
  );
}
