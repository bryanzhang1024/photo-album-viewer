/**
 * 卡片文字的唯一格式化入口。
 *
 * 文件夹页与 Cos 页都从这里取次行文字，避免同一套规则在组件/CSS 里各抄一份
 * （4.0 时期 cos.css 曾复制 folder.css 的卡片规则，两边逐渐走样）。
 */

/** 目录与照片共用的日期写法。 */
export function formatDate(mtimeMs) {
  if (!mtimeMs) return '—';
  const date = new Date(mtimeMs);
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

/**
 * 目录卡次行：容器目录给子文件夹数与直系张数，叶子目录给张数与修改日期。
 * 与 4.4.1 之前 GridCard 里的规则完全一致，只改成可复用函数。
 */
export function folderMeta(item) {
  if (item.childCount > 0) return `${item.childCount} 个子文件夹 · ${item.imageCount ?? 0} 张`;
  return `${item.imageCount ?? 0} 张${item.mtimeMs ? ` · ${formatDate(item.mtimeMs)}` : ''}`;
}

/**
 * 按 macOS 访达十进制口径格式化图片文件大小：
 * < 1 MB 用整数 KB；1–99.9 MB 用 1 位小数 MB；≥ 100 MB 用整数 MB；≥ 1000 MB 用 1 位小数 GB。
 */
export function formatImageSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 KB';
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
  if (bytes >= 100_000_000) return `${Math.round(bytes / 1_000_000)} MB`;
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  return `${Math.round(bytes / 1_000)} KB`;
}

/**
 * 照片卡次行：大小与修改日期。
 * item 可以是目录快照的图片（mtimeMs），也可以是 Cos 媒体（lastModified 为 Date）。
 */
export function imageMeta(item) {
  return `${formatImageSize(item.size)} · ${formatDate(item.mtimeMs || item.lastModified)}`;
}

function comicAttribution(item) {
  if (item.group) return item.group;
  const segments = String(item.relativePath || '').split('/').filter(Boolean);
  if (segments.length === 0) return '';
  const parents = segments[segments.length - 1] === item.title ? segments.slice(0, -1) : segments;
  return parents[parents.length - 1] || '';
}

export function comicMeta(item, now = Date.now()) {
  const pages = `${item.imageCount ?? item.pages?.length ?? 0} 页`;
  const source = comicAttribution(item);
  if (item.available === false) return ['离线', pages, source].filter(Boolean).join(' · ');
  const when = item.recentAt ? formatRelativeDate(item.recentAt, now) : '';
  return [pages, when, source].filter(Boolean).join(' · ');
}

function formatRelativeDate(value, now = Date.now()) {
  const time = Number(value);
  if (!Number.isFinite(time)) return '';
  const days = Math.max(0, Math.floor((now - time) / 86400000));
  if (days === 0) return '今天';
  if (days === 1) return '昨天';
  if (days < 7) return `${days}天前`;
  const date = new Date(time);
  const current = new Date(now);
  if (date.getFullYear() !== current.getFullYear()) {
    return `${String(date.getFullYear()).slice(-2)}/${date.getMonth() + 1}`;
  }
  return `${date.getMonth() + 1}/${date.getDate()}`;
}
