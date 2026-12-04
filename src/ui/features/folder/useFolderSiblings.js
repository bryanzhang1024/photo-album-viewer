import { useEffect, useMemo, useState } from 'react';
import { getDirectoryLevel, toChildFolderItems } from '../../data/directory';
import { compareFolders } from '../../data/folderSort';
import { getFolderSort } from '../../data/prefs';

const EMPTY_PATHS = [];
const parentOf = path => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** Sibling order comes from the parent snapshot, never from the history entry. */
export default function useFolderSiblings(source, relativePath, refreshGeneration, refreshPending) {
  const { sourceId, rootPath } = source;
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
        const paths = toChildFolderItems(snapshot).sort(compareFolders(sort)).map(item => item.relativePath);
        setResolved({ request, paths });
      })
      .catch(() => {
        // An unreadable parent leaves sibling navigation unavailable.
      });
    return () => { active = false; };
  }, [request]);

  const paths = request && resolved?.request === request ? resolved.paths : EMPTY_PATHS;
  return { paths, index: paths.indexOf(relativePath) };
}
