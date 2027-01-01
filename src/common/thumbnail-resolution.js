export const THUMBNAIL_EDGE_BUCKETS = [240, 360, 480, 640, 900];

export function getThumbnailMaxEdge(width, height, devicePixelRatio) {
  const w = Number(width);
  const h = Number(height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return undefined;
  const dpr = Number.isFinite(Number(devicePixelRatio)) && Number(devicePixelRatio) > 0
    ? Number(devicePixelRatio) : 1;
  const physicalEdge = Math.max(w, h) * dpr;
  return THUMBNAIL_EDGE_BUCKETS.find(edge => edge >= physicalEdge)
    || Math.ceil(physicalEdge);
}

export function getCurrentThumbnailMaxEdge(width, height) {
  return getThumbnailMaxEdge(width, height, typeof window !== 'undefined' ? window.devicePixelRatio : 1);
}
