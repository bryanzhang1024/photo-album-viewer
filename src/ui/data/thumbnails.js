import { getRootPathFlavor, normalizeAbsolutePath, resolvePortableRelativePath } from '../../common/path-codec';
import { invoke, CHANNELS } from './ipc';

const MAX_CACHE_ENTRIES = 4000;
const cache = new Map();
const latestUrlByPath = new Map();
const pending = new Map();
const invalidationListeners = new Set();
const subscribersByPath = new Map();
const inFlightByPath = new Map();
const cancelCandidates = new Map();
let cacheGeneration = 0;

function rememberThumbnail(key, url) {
  cache.delete(key);
  cache.set(key, url);
  const separator = key.indexOf('\u0000');
  if (separator >= 0) latestUrlByPath.set(key.slice(0, separator), url);
  if (cache.size > MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
}

export function clearRendererThumbnailCaches() {
  cacheGeneration++;
  cache.clear();
  latestUrlByPath.clear();
  pending.clear();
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
    if (!subscribersByPath.has(key) && inFlightByPath.has(key)) {
      // A later mount must not join a request we have asked the main process to cancel.
      deletePathEntries(pending, key);
      paths.push(absolutePath);
    }
  }
  cancelCandidates.clear();
  if (paths.length) invoke(CHANNELS.CANCEL_THUMBNAILS, paths).catch(() => {});
}

function thumbnailPathKey(absolutePath) {
  // Folder paths are portable; the Cos index may return native Windows separators.
  // On POSIX a backslash can be part of a filename, not a separator.
  if (getRootPathFlavor(absolutePath) === 'posix' && absolutePath.includes('\\')) return absolutePath;
  try { return normalizeAbsolutePath(absolutePath).absolutePath; } catch { return absolutePath; }
}

function deletePathEntries(entries, pathKey) {
  const prefix = `${pathKey}\u0000`;
  for (const key of entries.keys()) {
    if (key.startsWith(prefix)) entries.delete(key);
  }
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

function thumbnailCacheKey(absolutePath, mtimeMs, size, maxEdge) {
  const version = Number.isFinite(mtimeMs) ? mtimeMs : '';
  return `${thumbnailPathKey(absolutePath)}\u0000${version}:${Number.isFinite(size) ? size : ''}:${Number.isFinite(maxEdge) ? maxEdge : ''}`;
}

export function invalidateThumbnailKey(rootPath, relativePath, absolutePath, mtimeMs, failedUrl, size, maxEdge) {
  const path = absolutePath || (rootPath && relativePath && resolvePortableRelativePath(rootPath, relativePath));
  if (!path || !failedUrl) return;
  const key = thumbnailCacheKey(path, mtimeMs, size, maxEdge);
  // Another card may already be retrying or have cached a replacement URL.
  if (cache.get(key) === failedUrl) cache.delete(key);
  const pathKey = thumbnailPathKey(path);
  if (latestUrlByPath.get(pathKey) === failedUrl) latestUrlByPath.delete(pathKey);
}

function loadPathThumbnail(absolutePath, priority, mtimeMs, options) {
  ensureInvalidationListener();
  const key = thumbnailCacheKey(absolutePath, mtimeMs, options?.size, options?.maxEdge);
  const hit = cache.get(key);
  if (hit) {
    rememberThumbnail(key, hit);
    return hit;
  }
  if (pending.has(key)) return pending.get(key);

  const args = options ? [priority, mtimeMs, options]
    : Number.isFinite(mtimeMs) ? [priority, mtimeMs] : [priority];
  const request = requestThumbnail(absolutePath, () => invoke(CHANNELS.GET_THUMBNAIL, absolutePath, ...args))
    .then((url) => {
      // A global cache reset or cancellation can detach this request.
      if (pending.get(key) !== request) return null;
      if (url) rememberThumbnail(key, url);
      return url || null;
    })
    .finally(() => {
      if (pending.get(key) === request) pending.delete(key);
    });
  pending.set(key, request);
  return request;
}

/**
 * 取缩略图 URL。主进程负责生成并返回 thumbnail-protocol 地址；
 * 结果按绝对路径和文件版本有界缓存，同一张图不会重复请求。
 */
export function peekThumbnail(rootPath, relativePath, mtimeMs, options) {
  if (!rootPath || !relativePath) return '';
  return peekThumbnailByPath(resolvePortableRelativePath(rootPath, relativePath), mtimeMs, options);
}

export function peekThumbnailByPath(absolutePath, mtimeMs, options) {
  if (!absolutePath) return '';
  return cache.get(thumbnailCacheKey(absolutePath, mtimeMs, options?.size, options?.maxEdge)) || '';
}

export function peekLatestThumbnailByPath(absolutePath) {
  if (!absolutePath) return '';
  return latestUrlByPath.get(thumbnailPathKey(absolutePath)) || '';
}

export async function loadThumbnail(rootPath, relativePath, priority = 0, mtimeMs, options) {
  if (!rootPath || !relativePath) return null;
  return loadPathThumbnail(resolvePortableRelativePath(rootPath, relativePath), priority, mtimeMs, options);
}

/** 已知绝对路径时取缩略图。分辨率由主进程设置，保留旧调用的参数位置。 */
export async function loadThumbnailByPath(absolutePath, _resolution = 600, priority = 0, mtimeMs, options) {
  if (!absolutePath) return '';
  try {
    return (await loadPathThumbnail(absolutePath, priority, mtimeMs, options)) || '';
  } catch {
    return '';
  }
}
