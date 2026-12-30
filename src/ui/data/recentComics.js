import { invoke, subscribe, CHANNELS } from './ipc';

export function getRecentComics(options = {}) {
  return invoke(CHANNELS.RECENT_COMICS_GET, options);
}
export function saveRecentComicsRange(range) {
  return invoke(CHANNELS.RECENT_COMICS_SAVE_RANGE, range);
}
export function saveRecentComicsRanges(ranges) {
  return invoke(CHANNELS.RECENT_COMICS_SAVE_RANGE, { ranges });
}
export function removeRecentComicsRange(rangeId) {
  return invoke(CHANNELS.RECENT_COMICS_REMOVE_RANGE, { rangeId });
}
export function refreshRecentComics() { return invoke(CHANNELS.RECENT_COMICS_REFRESH); }
export function markRecentComicViewed(bookId, contentVersion) {
  return invoke(CHANNELS.RECENT_COMICS_MARK_VIEWED, { bookId, contentVersion });
}
export function subscribeRecentComics(listener) { return subscribe(CHANNELS.RECENT_COMICS_UPDATED, listener); }
