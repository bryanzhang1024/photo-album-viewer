import { useCallback, useEffect, useRef, useState } from 'react';
import { getDirectoryLevel, toFolderItems } from '../../data/directory';

/** 读取一层目录快照并摊平成卡片列表。 */
export default function useFolderSnapshot(source, relativePath, onSnapshotReady) {
  const [state, setState] = useState({ status: 'idle', snapshot: null, items: [], error: '' });
  const [tick, setTick] = useState(0);
  const forceNextRef = useRef(false);
  const reportedNavigation = useRef(null);
  const reload = useCallback((force = true) => {
    if (force !== false) forceNextRef.current = true;
    setTick((value) => value + 1);
  }, []);

  useEffect(() => {
    const sourceId = source?.sourceId;
    if (!sourceId) return undefined;
    let alive = true;
    const forceRefresh = forceNextRef.current;
    forceNextRef.current = false;
    setState((previous) => previous.status === 'ready' && previous.sourceId === sourceId
      && previous.relativePath === relativePath
      ? previous
      : { status: 'loading', snapshot: null, items: [], error: '' });
    getDirectoryLevel(source, relativePath, forceRefresh ? { forceRefresh: true } : null)
      .then((snapshot) => {
        if (alive) {
          setState({ status: 'ready', snapshot, items: toFolderItems(snapshot), error: '', sourceId, relativePath, settledTick: tick });
          const previous = reportedNavigation.current;
          if (snapshot.status === 'ready'
            && (previous?.sourceId !== sourceId || previous.relativePath !== relativePath)) {
            onSnapshotReady?.(sourceId, relativePath, snapshot);
            reportedNavigation.current = { sourceId, relativePath };
          }
        }
      })
      .catch((error) => {
        if (alive) {
          setState({ status: 'error', snapshot: null, items: [], error: error?.message || '目录扫描失败', settledTick: tick });
        }
      });
    return () => {
      alive = false;
    };
  }, [source, relativePath, tick, onSnapshotReady]);

  return {
    ...state, reload, refreshGeneration: tick, refreshPending: tick > 0 && tick !== state.settledTick
  };
}
