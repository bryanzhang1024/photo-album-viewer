import { useEffect, useMemo, useState } from 'react';
import { getDirectoryLevel, toChildFolderItems } from '../../data/directory';
import { compareFolders } from '../../data/folderSort';
import { getFolderSort } from '../../data/prefs';

const EMPTY_PATHS = [];
const parentOf = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** An entry can supply the parent order; after a refresh resolve it from disk instead. */
export default function useFolderSiblings(source, relativePath, hint, refreshGeneration, refreshPending) {
  const { sourceId, rootPath } = source;
  const parentPath = parentOf(relativePath);
  const hintedPaths = useMemo(() => (
    relativePath && refreshGeneration === 0 && Array.isArray(hint) && hint.includes(relativePath)
      && hint.every(path => typeof path === 'string' && path && parentOf(path) === parentPath)
      && new Set(hint).size === hint.length
      ? hint : null
  ), [relativePath, parentPath, hint, refreshGeneration]);

  // A forced scan of the current folder invalidates its parent's cached counts.
  const request = useMemo(() => (
    relativePath && !hintedPaths && !refreshPending ? { sourceId, rootPath, parentPath } : null
  ), [sourceId, rootPath, relativePath, parentPath, hintedPaths, refreshGeneration, refreshPending]);
  const [resolved, setResolved] = useState(null);

  useEffect(() => {
    if (!request) return undefined;
    let active = true;
    getDirectoryLevel(request, request.parentPath)
      .then((snapshot) => {
        if (!active) return;
        const sort = getFolderSort(request.sourceId, request.parentPath);
        const paths = toChildFolderItems(snapshot).sort(compareFolders(sort)).map(item => item.relativePath);
        setResolved({ request, paths });
      })
      .catch(() => {
        // An unreadable parent leaves sibling navigation unavailable.
      });
    return () => { active = false; };
  }, [request]);

  const paths = hintedPaths ?? (request && resolved?.request === request ? resolved.paths : EMPTY_PATHS);
  const index = paths.indexOf(relativePath);
  return { paths, index, canPrev: index > 0, canNext: index >= 0 && index < paths.length - 1 };
}
