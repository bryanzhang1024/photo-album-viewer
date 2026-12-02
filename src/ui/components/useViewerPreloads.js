import { useLayoutEffect, useReducer, useRef } from 'react';
import { localImageUrl } from '../data/album';

// Keep only the visible spread plus two neighbors on either side, including
// wrapping for a fully loaded album. Only aspect ratios (not decoded pixels)
// survive eviction, so returning to a spread does not change its pairing.
export default function useViewerPreloads(images, index, endIndex, hasMore) {
  const cache = useRef(new Map()).current;
  const landscapes = useRef(new Map()).current;
  const [, refresh] = useReducer(value => value + 1, 0);
  const paths = new Set();
  const length = images.length;
  const visible = images.slice(index, endIndex + 1).map((_, offset) => index + offset);
  const neighbors = [index - 1, endIndex + 1, index - 2, endIndex + 2];
  for (const offset of length ? [...visible, ...neighbors] : []) {
    const target = hasMore ? offset : (offset + length) % length;
    const path = images[target]?.path;
    if (path) paths.add(path);
  }

  function complete(path, image, failed = false) {
    const entry = cache.get(path);
    const size = image?.naturalWidth && image?.naturalHeight
      ? { width: image.naturalWidth, height: image.naturalHeight } : null;
    if (entry?.ready && entry.failed === failed && entry.size?.width === size?.width
      && entry.size?.height === size?.height) return;
    if (size) landscapes.set(path, size.width / size.height > 1.2);
    cache.set(path, { ...entry, ready: true, size, failed });
    refresh();
  }

  useLayoutEffect(() => {
    for (const [path, entry] of cache) {
      if (!paths.has(path)) {
        cache.delete(path);
        if (entry.image && !entry.ready) entry.image.removeAttribute('src');
      }
    }
    for (const path of paths) {
      if (cache.has(path)) continue;
      const url = localImageUrl(path);
      if (!url) continue;
      const image = new Image();
      cache.set(path, { image });
      image.src = url;
      if (!image.decode) continue;
      image.decode().then(() => {
        if (cache.get(path)?.image === image) complete(path, image);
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

  return { cache, landscapes, complete };
}
