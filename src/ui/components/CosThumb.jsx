import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CollectionsIcon } from '../icons';
import { loadMediaThumbnail, invalidateMediaThumbnail, getCosCoverRevision, subscribeCosCoverChanges } from '../data/cos';
import { retainThumbnailPath, subscribeThumbnailCacheInvalidation, getThumbnailCacheGeneration } from '../data/thumbnails';

/** Cos 封面缩略图：先占位，拿到 URL 后替换；失效时自动重试一次。 */
export default function CosThumb({ mediaId, className = '', deferRequest = false }) {
  const [src, setSrc] = useState('');
  const [retryUrl, setRetryUrl] = useState('');
  const thumbRef = useRef(null);
  const retriedRef = useRef(false);
  const generation = useSyncExternalStore(subscribeThumbnailCacheInvalidation, getThumbnailCacheGeneration);
  const coverRevision = useSyncExternalStore(subscribeCosCoverChanges, getCosCoverRevision);

  useEffect(() => {
    retriedRef.current = false;
    setRetryUrl('');
  }, [mediaId, generation, coverRevision]);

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
      }, retryUrl).then((url) => {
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
  }, [mediaId, deferRequest, retryUrl, generation, coverRevision]);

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
      decoding="async"
      draggable={false}
      style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
      onError={() => {
        if (retriedRef.current) {
          setSrc('');
          return;
        }
        retriedRef.current = true;
        invalidateMediaThumbnail(mediaId, src);
        setRetryUrl(src);
      }}
    />
  );
}
