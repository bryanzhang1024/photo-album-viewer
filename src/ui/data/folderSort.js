import { fileKindLabel } from './files';
import { albumImageAbsolutePath } from './album';

export function compareWith(key, direction) {
  const sign = direction === 'desc' ? -1 : 1;
  return (left, right) => {
    const a = key === 'kind' ? fileKindLabel(left) : left[key];
    const b = key === 'kind' ? fileKindLabel(right) : right[key];
    const missingA = a === undefined || a === null || Number.isNaN(a);
    const missingB = b === undefined || b === null || Number.isNaN(b);
    if (missingA && missingB) return 0;
    if (missingA) return 1;
    if (missingB) return -1;
    if (key === 'name' || key === 'kind') {
      return sign * String(a).localeCompare(String(b), 'zh-Hans-CN', { numeric: true });
    }
    return sign * (a - b);
  };
}

export function compareFolders({ field, direction }) {
  const folderField = ['name', 'imageCount', 'childCount', 'mtimeMs'].includes(field) ? field : 'name';
  return compareWith(folderField, direction);
}

/** Keep the favorite bucket first, independent of the comparator's direction. */
export function sortWithPinnedFolders(items, compare, rootPath, pinnedFolderPaths) {
  if (!pinnedFolderPaths?.size) return [...items].sort(compare);

  const pinned = [];
  const rest = [];
  for (const item of items) {
    if (item.kind === 'folder' && pinnedFolderPaths.has(albumImageAbsolutePath(rootPath, item.relativePath))) {
      pinned.push(item);
    } else {
      rest.push(item);
    }
  }
  return [...pinned.sort(compare), ...rest.sort(compare)];
}
