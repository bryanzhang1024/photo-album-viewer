import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CollectionsIcon } from '../icons';
import { loadMediaThumbnail, invalidateMediaThumbnail, peekMediaThumbnail, getCosCoverRevision, subscribeCosCoverChanges } from '../data/cos';
import { retainThumbnailPath, subscribeThumbnailCacheInvalidation, getThumbnailCacheGeneration } from '../data/thumbnails';

/** Cos 封面缩略图：先占位，拿到 URL 后替换；失效时自动重试一次。 */
export default function CosThumb({ mediaId, className = '', deferRequest = false, maxEdge, priority = 0, fastScrolling = false, deferMs = 0 }) {
  const [retryUrl, setRetryUrl] = useState('');
  const [src, setSrc] = useState(() => (!retryUrl && mediaId ? peekMediaThumbnail(mediaId, maxEdge) : ''));
  const thumbRef = useRef(null);
  const retriedRef = useRef(false);
  const generation = useSyncExternalStore(subscribeThumbnailCacheInvalidation, getThumbnailCacheGeneration);
  const coverRevision = useSyncExternalStore(subscribeCosCoverChanges, getCosCoverRevision);

  useEffect(() => {
    retriedRef.current = false;
    setRetryUrl('');
  }, [mediaId, maxEdge, generation, coverRevision]);

  useEffect(() => {
    let alive = true;
    const cachedSrc = !retryUrl && mediaId ? peekMediaThumbnail(mediaId, maxEdge) : '';
    setSrc(cachedSrc);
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
      }, retryUrl, maxEdge, priority).then((url) => {
        if (alive && generation === getThumbnailCacheGeneration()) setSrc(url);
      }).catch(() => {});
    };
    let observer;
    let timer;
    const cover = thumbRef.current?.parentElement;
    const delay = cachedSrc ? 0 : fastScrolling ? 85 : Math.max(deferMs, priority > 0 ? 60 : 0);
    const schedule = () => {
      if (delay) timer = setTimeout(load, delay);
      else load();
    };
    if (deferRequest && cover && typeof IntersectionObserver === 'function') {
      observer = new IntersectionObserver((entries) => {
        if (!alive || !entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        schedule();
      });
      observer.observe(cover);
    } else {
      schedule();
    }
    return () => {
      alive = false;
      observer?.disconnect();
      if (timer) clearTimeout(timer);
      release?.();
    };
  }, [mediaId, deferRequest, retryUrl, maxEdge, priority, fastScrolling, deferMs, generation, coverRevision]);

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
      draggable={false}
      style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
      onError={() => {
        if (retriedRef.current) {
          setSrc('');
          return;
        }
        retriedRef.current = true;
        invalidateMediaThumbnail(mediaId, src, maxEdge);
        setRetryUrl(src);
      }}
    />
  );
}
