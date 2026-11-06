import React, { useEffect, useRef, useState } from 'react';
import { CollectionsIcon } from '../icons';
import { loadMediaThumbnail } from '../data/cos';

/** Cos 封面缩略图：先占位，拿到 URL 后替换。 */
export default function CosThumb({ mediaId, className = '', deferRequest = false }) {
  const [src, setSrc] = useState('');
  const thumbRef = useRef(null);
  useEffect(() => {
    let alive = true;
    setSrc('');
    if (!mediaId) return undefined;

    const load = () => {
      loadMediaThumbnail(mediaId).then((url) => {
        if (alive) setSrc(url);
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
    };
  }, [mediaId, deferRequest]);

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
    />
  );
}
