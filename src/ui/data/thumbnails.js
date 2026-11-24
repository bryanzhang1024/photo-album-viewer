import { getRootPathFlavor, normalizeAbsolutePath, resolvePortableRelativePath } from '../../common/path-codec';
import { invoke, CHANNELS } from './ipc';

const MAX_CACHE_ENTRIES = 4000;
const cache = new Map();
const absoluteCache = new Map();
const invalidationListeners = new Set();
const subscribersByPath = new Map();
const inFlightByPath = new Map();
const cancelCandidates = new Map();
let cacheGeneration = 0;

function setBounded(map, key, value) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  if (map.size > MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

export function clearRendererThumbnailCaches() {
  cacheGeneration++;
  cache.clear();
  absoluteCache.clear();
  for (const listener of invalidationListeners) {
    try { listener(); } catch {}
  }
}

export function subscribeThumbnailCacheInvalidation(listener) {
  invalidationListeners.add(listener);
  ensureInvalidationListener();
  return () => invalidationListeners.delete(listener);
}

export function getThumbnailCacheGeneration() {
  return cacheGeneration;
}

function flushThumbnailCancellations() {
  const paths = [];
  for (const [key, absolutePath] of cancelCandidates) {
    if (!subscribersByPath.has(key) && inFlightByPath.has(key)) paths.push(absolutePath);
  }
  cancelCandidates.clear();
  if (paths.length) invoke(CHANNELS.CANCEL_THUMBNAILS, paths).catch(() => {});
}

function thumbnailPathKey(absolutePath) {
  // Folder paths are portable; the Cos index may return native Windows separators.
  if (getRootPathFlavor(absolutePath) === 'win32') {
    try { return normalizeAbsolutePath(absolutePath).absolutePath; } catch {}
  }
  return absolutePath;
}

export function retainThumbnailPath(absolutePath) {
  if (!absolutePath) return () => {};
  const key = thumbnailPathKey(absolutePath);
  subscribersByPath.set(key, (subscribersByPath.get(key) || 0) + 1);
  return () => {
    const remaining = subscribersByPath.get(key) - 1;
    if (remaining > 0) {
      subscribersByPath.set(key, remaining);
      return;
    }
    subscribersByPath.delete(key);
    if (!inFlightByPath.has(key)) return;
    if (!cancelCandidates.size) queueMicrotask(flushThumbnailCancellations);
    cancelCandidates.set(key, absolutePath);
  };
}

export async function requestThumbnail(absolutePath, request) {
  const key = thumbnailPathKey(absolutePath);
  inFlightByPath.set(key, (inFlightByPath.get(key) || 0) + 1);
  try {
    return await request();
  } finally {
    const remaining = inFlightByPath.get(key) - 1;
    if (remaining) inFlightByPath.set(key, remaining);
    else inFlightByPath.delete(key);
  }
}

let wiredInvalidation = false;
function ensureInvalidationListener() {
  if (wiredInvalidation || typeof window === 'undefined') return;
  const api = window.electronAPI;
  if (typeof api?.on !== 'function') return;
  wiredInvalidation = true;
  api.on(CHANNELS.THUMBNAIL_CACHE_INVALIDATED, () => {
    clearRendererThumbnailCaches();
  });
}

export function invalidateThumbnailKey(rootPath, relativePath, absolutePath = '') {
  const path = absolutePath || (rootPath && relativePath && resolvePortableRelativePath(rootPath, relativePath));
  if (!path) return;
  for (const key of cache.keys()) {
    if (key === path || key.startsWith(`${path}\u0000`)) cache.delete(key);
  }
  for (const key of absoluteCache.keys()) {
    if (key.startsWith(`${path}\u0000`)) absoluteCache.delete(key);
  }
}

function requestThumbnailUrl(absolutePath, priority, mtimeMs) {
  const args = Number.isFinite(mtimeMs) ? [priority, mtimeMs] : [priority];
  return requestThumbnail(absolutePath, () => invoke(CHANNELS.GET_THUMBNAIL, absolutePath, ...args));
}

/**
 * 取缩略图 URL。主进程负责生成并返回 thumbnail-protocol 地址；
 * 结果按绝对路径和文件版本有界缓存，同一张图不会重复请求。
 */
export async function loadThumbnail(rootPath, relativePath, priority = 0, mtimeMs) {
  ensureInvalidationListener();
  if (!rootPath || !relativePath) return null;
  const absolutePath = resolvePortableRelativePath(rootPath, relativePath);
  const key = Number.isFinite(mtimeMs) ? `${absolutePath}\u0000${mtimeMs}` : absolutePath;
  if (cache.has(key)) {
    const hit = cache.get(key);
    setBounded(cache, key, hit);
    return hit;
  }
  const generation = cacheGeneration;
  const url = await requestThumbnailUrl(absolutePath, priority, mtimeMs);
  if (generation !== cacheGeneration) return null;
  if (url) setBounded(cache, key, url);
  return url || null;
}

/** 已知绝对路径时取缩略图（主进程生成，已授权根之外的路径会被拒绝）。 */
export async function loadThumbnailByPath(absolutePath, resolution = 600, priority = 0, mtimeMs) {
  ensureInvalidationListener();
  if (!absolutePath) return '';
  const key = `${absolutePath}\u0000${resolution}\u0000${Number.isFinite(mtimeMs) ? mtimeMs : ''}`;
  if (absoluteCache.has(key)) {
    const hit = absoluteCache.get(key);
    setBounded(absoluteCache, key, hit);
    return hit;
  }
  const generation = cacheGeneration;
  const url = await requestThumbnailUrl(absolutePath, priority, mtimeMs)
    .catch(() => null);
  if (generation !== cacheGeneration) return '';
  if (url) setBounded(absoluteCache, key, url);
  return url || '';
}
