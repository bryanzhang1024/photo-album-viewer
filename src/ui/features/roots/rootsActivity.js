/**
 * 「最近有变化」的纯函数部分：从每个来源根的目录快照里取候选、过滤、排序。
 * 放在独立模块里，是为了不用渲染页面就能测聚合规则。
 */

/** 只看最近 7 天。 */
export const RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** 列表最多几条。 */
export const FEED_LIMIT = 10;

function trimTrailingSlash(value) {
  return String(value || '').replace(/\\/g, '/').replace(/\/+$/, '');
}

/** 把来源根 + 相对路径拼成绝对路径，用来判断「这个子目录是不是另一个来源的根」。 */
export function absolutePathOf(rootPath, relativePath = '') {
  const base = trimTrailingSlash(rootPath);
  const relative = String(relativePath || '').replace(/^\/+/, '');
  return relative ? `${base}/${relative}` : (base || '/');
}

export function registeredRootPaths(sources = []) {
  return new Set((sources || []).map((source) => absolutePathOf(source?.rootPath, '')));
}

/**
 * 来源根及首层子目录，有直接图片且近期有变化才入榜。
 */
export function buildSourceEntries(source, snapshot, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const windowMs = Number.isFinite(options.windowMs) ? options.windowMs : RECENT_WINDOW_MS;
  const registeredPaths = options.registeredPaths instanceof Set ? options.registeredPaths : new Set();
  const children = Array.isArray(snapshot?.children) ? snapshot.children : [];
  const entries = [];

  const realRoot = snapshot?.locator?.realPath || snapshot?.locator?.absolutePath || source?.rootPath;
  function addEntry(relativePath, name, imageCount, mtimeMs, cover) {
    if (imageCount <= 0 || !Number.isFinite(mtimeMs) || mtimeMs <= 0 || now - mtimeMs > windowMs) return;
    entries.push({
      key: `${source.sourceId}:${relativePath}`,
      sourceId: source.sourceId,
      sourceLabel: source.label || '',
      relativePath,
      absolutePath: absolutePathOf(realRoot, relativePath),
      name,
      imageCount,
      mtimeMs,
      cover
    });
  }

  const directMedia = snapshot?.directMedia || [];
  const rootMtime = directMedia.reduce((latest, media) => Math.max(latest, media.mtimeMs || 0),
    Number(snapshot?.mtimeMs) || 0);
  addEntry('', source.label || snapshot?.name, snapshot?.facts?.directMediaCount || 0,
    rootMtime, directMedia[0]?.relativePath || '');

  children.forEach((child) => {
    const relativePath = child?.ref?.relativePath;
    if (typeof relativePath !== 'string' || !relativePath) return;
    if (registeredPaths.has(absolutePathOf(source.rootPath, relativePath))) return;
    addEntry(relativePath, child.name || relativePath.split('/').pop(),
      Number(child.facts?.directMediaCount) || 0, Number(child.mtimeMs),
      child.approximate?.coverSamples?.[0] || '');
  });

  return entries;
}

/** 把各来源的候选合成一个按修改时间倒序的列表。 */
export function mergeFeed(entriesBySource = {}, limit = FEED_LIMIT) {
  const all = [];
  Object.values(entriesBySource || {}).forEach((list) => {
    if (Array.isArray(list)) all.push(...list);
  });
  const unique = new Map();
  for (const entry of all) {
    const pathKey = entry.absolutePath || entry;
    const current = unique.get(pathKey);
    if (!current || (current.relativePath && !entry.relativePath)
      || (Boolean(current.relativePath) === Boolean(entry.relativePath) && entry.mtimeMs > current.mtimeMs)) {
      unique.set(pathKey, entry);
    }
  }
  const result = [...unique.values()].sort((left, right) => right.mtimeMs - left.mtimeMs
    || String(left.name).localeCompare(String(right.name), 'zh-Hans-CN', { numeric: true }));
  return Number.isFinite(limit) ? result.slice(0, limit) : result;
}

/** 今天（本地时区）改过几个。 */
export function countToday(entries = [], now = Date.now()) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const startMs = start.getTime();
  return entries.filter((entry) => entry.mtimeMs >= startMs).length;
}

function startOfLocalDay(ms) {
  const day = new Date(ms);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

/** 行尾时间：今天 09:12 / 昨天 / 10-26。 */
export function formatWhen(ms, now = Date.now()) {
  if (!Number.isFinite(ms)) return '';
  const dayDiff = Math.round((startOfLocalDay(now) - startOfLocalDay(ms)) / (24 * 60 * 60 * 1000));
  if (dayDiff === 0) {
    const date = new Date(ms);
    return `今天 ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }
  if (dayDiff === 1) return '昨天';
  const date = new Date(ms);
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}
