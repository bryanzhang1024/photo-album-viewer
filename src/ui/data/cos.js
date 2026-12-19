import { invoke, CHANNELS, subscribe } from './ipc';
import { getThumbnailCacheGeneration, requestThumbnail, subscribeThumbnailCacheInvalidation } from './thumbnails';
import { mediaContentVersion } from './album';

export const getPersonState = (options) => (
  options ? invoke(CHANNELS.COS_GET_PERSON_STATE, options) : invoke(CHANNELS.COS_GET_PERSON_STATE)
);
export const setPersonLiked = (id, liked) => invoke(CHANNELS.COS_SET_PERSON_LIKED, id, liked);

export const getCharacterPinState = (options) => (
  options ? invoke(CHANNELS.COS_GET_CHARACTER_PIN_STATE, options) : invoke(CHANNELS.COS_GET_CHARACTER_PIN_STATE)
);
export const setCharacterPinned = (id, pinned) => invoke(CHANNELS.COS_SET_CHARACTER_PINNED, id, pinned);

export const getStatus = (options) => options ? invoke(CHANNELS.COS_GET_STATUS, options) : invoke(CHANNELS.COS_GET_STATUS);
export const refresh = () => invoke(CHANNELS.COS_REFRESH);
export const selectRoot = () => invoke(CHANNELS.COS_SELECT_ROOT);
export const removeRoot = (rootId) => invoke(CHANNELS.COS_REMOVE_ROOT, rootId);

export const listCharacters = (options) => invoke(CHANNELS.COS_LIST_CHARACTERS, options);
export const listCosers = (options) => invoke(CHANNELS.COS_LIST_COSERS, options);
export const listLooks = (options) => invoke(CHANNELS.COS_LIST_LOOKS, options);
export const listSets = (options) => invoke(CHANNELS.COS_LIST_SETS, options);
export const listSetIds = (options) => invoke(CHANNELS.COS_LIST_SET_IDS, options);
export const listRandomSetIds = (options) => invoke(CHANNELS.COS_LIST_RANDOM_SET_IDS, options);

export const getSet = (setId, locationId) => locationId
  ? invoke(CHANNELS.COS_GET_SET, setId, { locationId }) : invoke(CHANNELS.COS_GET_SET, setId);
export const getSetImages = (setId, options) => invoke(CHANNELS.COS_GET_SET_IMAGES, setId, options);
export const getMediaThumbnail = (mediaId, options) => options
  ? invoke(CHANNELS.COS_GET_MEDIA_THUMBNAIL, mediaId, options)
  : invoke(CHANNELS.COS_GET_MEDIA_THUMBNAIL, mediaId);
export const getMediaPath = (mediaId, options) => options
  ? invoke(CHANNELS.COS_GET_MEDIA_PATH, mediaId, options)
  : invoke(CHANNELS.COS_GET_MEDIA_PATH, mediaId);
export const showSetInFolder = (setId, locationId) => locationId
  ? invoke(CHANNELS.COS_SHOW_SET_IN_FOLDER, setId, { locationId }) : invoke(CHANNELS.COS_SHOW_SET_IN_FOLDER, setId);

const MAX_COS_THUMB_CACHE = 4000;
const mediaThumbnailCache = new Map();
const coverListeners = new Set();
let coverRevision = 0;
let stopCoverChanges;

export function getCosCoverRevision() {
  return coverRevision;
}

export function subscribeCosCoverChanges(listener) {
  if (!coverListeners.size) {
    const notify = () => {
      coverRevision++;
      for (const onChange of coverListeners) onChange();
    };
    const offSet = subscribe(CHANNELS.COS_SET_UPDATED, notify);
    const offIndex = subscribe(CHANNELS.COS_LIBRARY_UPDATED, payload => {
      if (payload?.type === 'index-ready') notify();
    });
    stopCoverChanges = () => { offSet(); offIndex(); };
  }
  coverListeners.add(listener);
  return () => {
    coverListeners.delete(listener);
    if (!coverListeners.size) stopCoverChanges?.();
  };
}

subscribeThumbnailCacheInvalidation(() => {
  mediaThumbnailCache.clear();
});

export function invalidateMediaThumbnail(mediaId, failedUrl) {
  if (mediaThumbnailCache.get(mediaId)?.url === failedUrl) mediaThumbnailCache.delete(mediaId);
}

/** 套图封面缩略图：同一物理路径与内容版本时复用。 */
export async function loadMediaThumbnail(mediaId, retainPath = () => true, retryUrl) {
  if (!mediaId) return '';
  const generation = getThumbnailCacheGeneration();
  const media = await getMediaPath(mediaId, { withVersion: true }).catch(() => null);
  const path = typeof media === 'string' ? media : media?.path;
  const version = mediaContentVersion(media);
  if (generation !== getThumbnailCacheGeneration() || !retainPath(path)) return '';
  const hit = mediaThumbnailCache.get(mediaId);
  if (hit?.path === path && hit?.version === version) {
    mediaThumbnailCache.delete(mediaId);
    mediaThumbnailCache.set(mediaId, hit);
    return hit.url;
  }
  const options = version || retryUrl ? { mtimeMs: media?.mtimeMs, size: media?.size, retryUrl } : undefined;
  const load = () => getMediaThumbnail(mediaId, options);
  // Keep the existing media-ID request if the path isn't available to track.
  const request = path ? requestThumbnail(path, load) : load();
  const url = await request.catch(() => null);
  if (generation !== getThumbnailCacheGeneration()) return '';
  if (url) {
    mediaThumbnailCache.set(mediaId, { path, version, url });
    if (mediaThumbnailCache.size > MAX_COS_THUMB_CACHE) {
      const oldest = mediaThumbnailCache.keys().next().value;
      if (oldest !== undefined) mediaThumbnailCache.delete(oldest);
    }
  }
  return url || '';
}

/** 卡片主行：去掉当前署名前缀与末尾作品括号。次行给作品与张数。 */
export function describeSet(set, context = {}) {
  let name = String(set.displayName || set.originalName || '');
  const coser = context.coserName;
  if (coser && name.startsWith(coser)) {
    name = name.slice(coser.length).replace(/^[\s｜|·-]+/, '');
  }
  name = name.replace(/[（(][^（）()]*[）)]\s*$/, '').trim();
  if (!name) name = set.displayName || '';
  const secondaryParts = [];
  const work = Array.isArray(set.works) && set.works.length > 0 ? set.works[0] : '';
  if (work) secondaryParts.push(work);
  else if (set.type) secondaryParts.push(set.type);
  if (Number.isFinite(set.imageCount)) secondaryParts.push(`${set.imageCount} 张`);
  return { name, meta: secondaryParts.join(' · ') };
}
