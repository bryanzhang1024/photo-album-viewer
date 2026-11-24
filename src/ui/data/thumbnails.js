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
  if (absolutePath) {
    for (const key of absoluteCache.keys()) {
      if (key === absolutePath || key.startsWith(`${absolutePath}@`)) absoluteCache.delete(key);
    }
    cache.delete(absolutePath);
    return;
  }
  if (rootPath && relativePath) {
    const abs = resolvePortableRelativePath(rootPath, relativePath);
    cache.delete(abs);
  }
}

/**
 * 取缩略图 URL。主进程负责生成并返回 thumbnail-protocol 地址；
 * 结果按绝对路径有界缓存，同一张图不会重复请求。
 */
export async function loadThumbnail(rootPath, relativePath, priority = 0) {
  ensureInvalidationListener();
  if (!rootPath || !relativePath) return null;
  const absolutePath = resolvePortableRelativePath(rootPath, relativePath);
  if (cache.has(absolutePath)) {
    const hit = cache.get(absolutePath);
    setBounded(cache, absolutePath, hit);
    return hit;
  }
  const generation = cacheGeneration;
  const url = await requestThumbnail(absolutePath, () => invoke(CHANNELS.GET_THUMBNAIL, absolutePath, priority));
  if (generation !== cacheGeneration) return null;
  if (url) setBounded(cache, absolutePath, url);
  return url || null;
}

/** 已知绝对路径时取缩略图（主进程生成，已授权根之外的路径会被拒绝）。 */
export async function loadThumbnailByPath(absolutePath, resolution = 600, priority = 0) {
  ensureInvalidationListener();
  if (!absolutePath) return '';
  const key = `${absolutePath}@${resolution}`;
  if (absoluteCache.has(key)) {
    const hit = absoluteCache.get(key);
    setBounded(absoluteCache, key, hit);
    return hit;
  }
  const generation = cacheGeneration;
  const url = await requestThumbnail(absolutePath, () => invoke(CHANNELS.GET_THUMBNAIL, absolutePath, priority))
    .catch(() => null);
  if (generation !== cacheGeneration) return '';
  if (url) setBounded(absoluteCache, key, url);
  return url || '';
}
