import { useLayoutEffect, useReducer, useRef } from 'react';
import { localImageUrl, mediaContentVersion } from '../data/album';

const mediaKey = image => `${image?.path || ''}\0${mediaContentVersion(image)}`;

// Keep only the visible spread plus two neighbors on either side, including
// wrapping for a fully loaded album. Only aspect ratios (not decoded pixels)
// survive eviction, so returning to a spread does not change its pairing.
export default function useViewerPreloads(images, index, endIndex, hasMore) {
  const cache = useRef(new Map()).current;
  const landscapes = useRef(new Map()).current;
  const [, refresh] = useReducer(value => value + 1, 0);
  const targets = new Map();
  const length = images.length;
  const visible = images.slice(index, endIndex + 1).map((_, offset) => index + offset);
  const neighbors = [index - 1, endIndex + 1, index - 2, endIndex + 2];
  for (const offset of length ? [...visible, ...neighbors] : []) {
    const target = hasMore ? offset : (offset + length) % length;
    const image = images[target];
    if (image?.path) targets.set(mediaKey(image), image);
  }

  function complete(file, image, failed = false) {
    const key = mediaKey(file);
    const entry = cache.get(key);
    const size = image?.naturalWidth && image?.naturalHeight
      ? { width: image.naturalWidth, height: image.naturalHeight } : null;
    if (entry?.ready && entry.failed === failed && entry.size?.width === size?.width
      && entry.size?.height === size?.height) return;
    if (size) landscapes.set(key, size.width / size.height > 1.2);
    cache.set(key, { ...entry, ready: true, size, failed });
    refresh();
  }

  function decodeFailed(file) {
    const key = mediaKey(file);
    const entry = cache.get(key);
    if (/\.(?:tiff?|hei[cf])$/i.test(file.path) && !entry?.retry) {
      cache.set(key, { retry: true });
      refresh();
      return;
    }
    complete(file, null, true);
  }

  useLayoutEffect(() => {
    for (const [key, entry] of cache) {
      if (!targets.has(key)) {
        cache.delete(key);
        if (entry.image && !entry.ready) entry.image.removeAttribute('src');
      }
    }
    for (const [key, file] of targets) {
      if (cache.has(key)) continue;
      const url = localImageUrl(file.path, file);
      if (!url) continue;
      const image = new Image();
      cache.set(key, { image });
      image.src = url;
      if (!image.decode) continue;
      image.decode().then(() => {
        if (cache.get(key)?.image === image) complete(file, image);
      }).catch(() => {
        // The visible element reports errors; a speculative decode can be cancelled.
      });
    }
  });

  useLayoutEffect(() => () => {
    for (const entry of cache.values()) {
      if (entry.image && !entry.ready) entry.image.removeAttribute('src');
    }
    cache.clear();
    landscapes.clear();
  }, [cache, landscapes]);

  return {
    entryFor: file => cache.get(mediaKey(file)),
    isWide: file => landscapes.get(mediaKey(file)) === true,
    complete,
    decodeFailed
  };
}
