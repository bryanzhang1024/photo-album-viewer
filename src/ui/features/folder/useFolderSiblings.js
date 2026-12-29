import { useEffect, useMemo, useState } from 'react';
import { getDirectoryLevel, toChildFolderItems } from '../../data/directory';
import { useFavoritesSnapshot } from '../../data/favorites';
import { compareFolders, sortWithPinnedFolders } from '../../data/folderSort';
import { getFolderSort } from '../../data/prefs';
import useSettings from '../../hooks/useSettings';

const EMPTY_PATHS = [];
const parentOf = path => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** Sibling order comes from the parent snapshot, never from the history entry. */
export default function useFolderSiblings(source, relativePath, refreshGeneration, refreshPending) {
  const { sourceId, rootPath } = source;
  const { pinFavoriteFolders } = useSettings();
  const { lookup } = useFavoritesSnapshot();
  const pinnedFolderPaths = pinFavoriteFolders ? lookup.folderPaths : undefined;
  const request = useMemo(() => (
    relativePath && !refreshPending ? { sourceId, rootPath, parentPath: parentOf(relativePath) } : null
  ), [sourceId, rootPath, relativePath, refreshGeneration, refreshPending]);
  const [resolved, setResolved] = useState(null);

  useEffect(() => {
    if (!request) return undefined;
    let active = true;
    getDirectoryLevel(request, request.parentPath)
      .then(snapshot => {
        if (!active) return;
        const sort = getFolderSort(request.sourceId, request.parentPath);
        setResolved({ request, sort, items: toChildFolderItems(snapshot) });
      })
      .catch(() => {
        // An unreadable parent leaves sibling navigation unavailable.
      });
    return () => { active = false; };
  }, [request]);

  const paths = useMemo(() => {
    if (!request || resolved?.request !== request) return EMPTY_PATHS;
    return sortWithPinnedFolders(resolved.items, compareFolders(resolved.sort), rootPath, pinnedFolderPaths)
      .map(item => item.relativePath);
  }, [request, resolved, rootPath, pinnedFolderPaths]);
  return { paths, index: paths.indexOf(relativePath) };
}
