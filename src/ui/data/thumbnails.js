import { resolvePortableRelativePath } from '../../common/path-codec';
import { invoke, CHANNELS } from './ipc';

const MAX_CACHE_ENTRIES = 4000;
const cache = new Map();
const absoluteCache = new Map();
const invalidationListeners = new Set();

function setBounded(map, key, value) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  if (map.size > MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

export function clearRendererThumbnailCaches() {
  cache.clear();
  absoluteCache.clear();
  for (const listener of invalidationListeners) {
    try { listener(); } catch {}
  }
}

export function subscribeThumbnailCacheInvalidation(listener) {
  invalidationListeners.add(listener);
  return () => invalidationListeners.delete(listener);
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
  const url = await invoke(CHANNELS.GET_THUMBNAIL, absolutePath, priority);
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
  const url = await invoke(CHANNELS.GET_THUMBNAIL, absolutePath, priority).catch(() => null);
  if (url) setBounded(absoluteCache, key, url);
  return url || '';
}
