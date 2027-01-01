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
export const listWorks = (options) => invoke(CHANNELS.COS_LIST_WORKS, options);
export const listStyles = (options) => invoke(CHANNELS.COS_LIST_STYLES, options);
export const listLooks = (options) => invoke(CHANNELS.COS_LIST_LOOKS, options);
export const trashSet = (setId, locationId) => invoke(CHANNELS.COS_TRASH_SET, { setId, locationId });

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

function mediaThumbnailKey(mediaId, maxEdge) { return `${mediaId}\u0000${Number.isFinite(maxEdge) ? maxEdge : ''}`; }

export function peekMediaThumbnail(mediaId, maxEdge) {
  return mediaThumbnailCache.get(mediaThumbnailKey(mediaId, maxEdge))?.url || '';
}

export function invalidateMediaThumbnail(mediaId, failedUrl, maxEdge) {
  const key = mediaThumbnailKey(mediaId, maxEdge);
  if (mediaThumbnailCache.get(key)?.url === failedUrl) mediaThumbnailCache.delete(key);
}

/** 套图封面缩略图：同一物理路径与内容版本时复用。 */
export async function loadMediaThumbnail(mediaId, retainPath = () => true, retryUrl, maxEdge, priority = 0) {
  if (!mediaId) return '';
  const generation = getThumbnailCacheGeneration();
  const media = await getMediaPath(mediaId, { withVersion: true }).catch(() => null);
  const path = typeof media === 'string' ? media : media?.path;
  const version = mediaContentVersion(media);
  if (generation !== getThumbnailCacheGeneration() || !retainPath(path)) return '';
  const cacheKey = mediaThumbnailKey(mediaId, maxEdge);
  const hit = mediaThumbnailCache.get(cacheKey);
  if (hit?.path === path && hit?.version === version) {
    mediaThumbnailCache.delete(cacheKey);
    mediaThumbnailCache.set(cacheKey, hit);
    return hit.url;
  }
  const options = version || retryUrl || Number.isFinite(maxEdge) ? { mtimeMs: media?.mtimeMs, size: media?.size, retryUrl, ...(Number.isFinite(maxEdge) ? { maxEdge } : {}) } : undefined;
  const load = () => options ? getMediaThumbnail(mediaId, { ...options, priority }) : getMediaThumbnail(mediaId);
  // Keep the existing media-ID request if the path isn't available to track.
  const request = path ? requestThumbnail(path, load) : load();
  const url = await request.catch(() => null);
  if (generation !== getThumbnailCacheGeneration()) return '';
  if (url) {
    mediaThumbnailCache.set(cacheKey, { path, version, url });
    if (mediaThumbnailCache.size > MAX_COS_THUMB_CACHE) {
      const oldest = mediaThumbnailCache.keys().next().value;
      if (oldest !== undefined) mediaThumbnailCache.delete(oldest);
    }
  }
  return url || '';
}

const SET_TITLE_CATEGORIES = ['原创写真', '角色Cos', '写真合集', '原创短集'];
const CREDIT_SEPARATOR = /^[\s｜|·\-–—]+/;

function stripCreditPrefix(text, credits, otherCredits) {
  const startsWithCredit = credit => {
    if (!text.startsWith(credit)) return false;
    const rest = text.slice(credit.length);
    return !rest || CREDIT_SEPARATOR.test(rest) || /^[（(]/.test(rest);
  };
  const credit = credits.find(startsWithCredit);
  // A shorter name can be a token prefix of a different collaborator's name.
  if (!credit || otherCredits.some(other => other.length >= credit.length && startsWithCredit(other))) return text;
  return text.slice(credit.length).replace(CREDIT_SEPARATOR, '');
}

function stripTitleLabels(title, labels) {
  const kept = [];
  let body = title;
  let suffix;
  while ((suffix = body.match(/\s*(?:（([^（）()]*)）|\(([^（）()]*)\))$/))) {
    if (!labels.has((suffix[1] ?? suffix[2]).trim())) kept.unshift(suffix[0]);
    body = body.slice(0, suffix.index);
  }
  return (body + kept.join('')).trim();
}

/** 卡片主行去掉重复署名与分类，但保留版本、期号等区分信息。 */
export function describeSet(set, context = {}) {
  const original = set.displayName || set.originalName || '';
  const title = String(original).trim();
  // Only the last formatted separator introduces a disambiguation suffix.
  const separator = [...title.matchAll(/\s+—\s+|(?<=[）)])—\s*/g)].at(-1);
  const body = separator ? title.slice(0, separator.index) : title;
  let tail = separator ? title.slice(separator.index + separator[0].length).trim() : '';
  const works = Array.isArray(set.works) ? set.works : [];
  const labels = new Set([...SET_TITLE_CATEGORIES, set.type, ...works]);
  let name = stripTitleLabels(body, labels);

  if (context.coserName) {
    const entities = Array.isArray(set.coserEntities) ? set.coserEntities : [];
    const entityNames = entity => [entity.name, ...(Array.isArray(entity.aliases) ? entity.aliases : [])]
      .filter(name => typeof name === 'string' && name.length);
    const person = entities.find(entity => entity.name === context.coserName)
      || entities.find(entity => entity.aliases?.includes(context.coserName));
    const credits = (person ? entityNames(person) : [context.coserName]).sort((a, b) => b.length - a.length);
    const otherCredits = entities.filter(entity => entity !== person).flatMap(entityNames);
    name = stripCreditPrefix(name, credits, otherCredits);
    tail = stripCreditPrefix(tail, credits, otherCredits);
    const issue = tail.match(/^(\d+)\s*-\s*/);
    if (issue) {
      const detail = tail.slice(issue[0].length);
      const cleaned = stripCreditPrefix(detail, credits, otherCredits);
      if (detail !== cleaned) tail = [issue[1], cleaned].filter(Boolean).join(' - ');
    }
  }
  // A formatted dash can also be part of the title itself. Leave its text in
  // place, but don't let it hide a redundant tag at the very end of the card.
  tail = (stripTitleLabels(tail, labels) || tail).replace(/\s+/g, ' ');
  name = [name, tail].filter(Boolean).join(' — ') || original;
  const secondaryParts = [];
  const work = works[0];
  if (work) secondaryParts.push(work);
  else if (set.type) secondaryParts.push(set.type);
  if (Number.isFinite(set.imageCount)) secondaryParts.push(`${set.imageCount} 张`);
  return { name, meta: secondaryParts.join(' · ') };
}
