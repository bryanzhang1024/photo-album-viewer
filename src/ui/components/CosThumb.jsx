import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CollectionsIcon } from '../icons';
import { loadMediaThumbnail, invalidateMediaThumbnail } from '../data/cos';
import { retainThumbnailPath, subscribeThumbnailCacheInvalidation, getThumbnailCacheGeneration } from '../data/thumbnails';

/** Cos 封面缩略图：先占位，拿到 URL 后替换；失效时自动重试一次。 */
export default function CosThumb({ mediaId, className = '', deferRequest = false }) {
  const [src, setSrc] = useState('');
  const [retryCount, setRetryCount] = useState(0);
  const thumbRef = useRef(null);
  const retriedRef = useRef(false);
  const generation = useSyncExternalStore(subscribeThumbnailCacheInvalidation, getThumbnailCacheGeneration);

  useEffect(() => {
    retriedRef.current = false;
    setRetryCount(0);
  }, [mediaId, generation]);

  useEffect(() => {
    let alive = true;
    setSrc('');
    if (!mediaId) return undefined;

    let release;
    let requested = false;
    const load = () => {
      if (requested) return;
      requested = true;
      loadMediaThumbnail(mediaId, (path) => {
        if (!alive || generation !== getThumbnailCacheGeneration()) return false;
        release = retainThumbnailPath(path);
        return true;
      }).then((url) => {
        if (alive && generation === getThumbnailCacheGeneration()) setSrc(url);
      }).catch(() => {});
    };
    let observer;
    const cover = thumbRef.current?.parentElement;
    if (deferRequest && cover && typeof IntersectionObserver === 'function') {
      observer = new IntersectionObserver((entries) => {
        if (!alive || !entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        load();
      });
      observer.observe(cover);
    } else {
      load();
    }
    return () => {
      alive = false;
      observer?.disconnect();
      release?.();
    };
  }, [mediaId, deferRequest, retryCount, generation]);

  if (!src) {
    return (
      <div ref={thumbRef} className={`thumb thumb-empty ${className}`}>
        <CollectionsIcon />
      </div>
    );
  }
  return (
    <img
      ref={thumbRef}
      className={`thumb ${className}`}
      src={src}
      alt=""
      loading="lazy"
      draggable={false}
      style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
      onError={() => {
        if (retriedRef.current) {
          setSrc('');
          return;
        }
        retriedRef.current = true;
        invalidateMediaThumbnail(mediaId);
        setRetryCount((n) => n + 1);
      }}
    />
  );
}
