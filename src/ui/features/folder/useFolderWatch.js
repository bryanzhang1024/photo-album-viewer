import { useCallback, useEffect, useLayoutEffect, useMemo } from 'react';
import { invalidateMovedFolderCovers, watchDirectory } from '../../data/directory';
import { subscribeImageMoves } from '../../data/imageMove';
import { getPortableRelativePath, resolvePortableRelativePath } from '../../../common/path-codec';
import { CHANNELS, subscribe } from '../../data/ipc';
import { usePaneCommandOwner } from '../../hooks/usePaneLayout';

const RECONNECT_DELAY = 3000;
let nextGeneration = 0;

export default function useFolderWatch({
  paneId, sourceId, rootPath, relativePath, status, snapshot, matchesSnapshot, refreshPending, reload, reloadOtherFiles, clearMovedSelection
}) {
  const focused = usePaneCommandOwner();
  const reloadAll = useCallback(() => {
    reload();
    reloadOtherFiles();
  }, [reload, reloadOtherFiles]);
  const subscription = useMemo(() => ({ paneId, generation: ++nextGeneration }), [paneId, sourceId, rootPath, relativePath]);

  useLayoutEffect(() => {
    const off = subscribe(CHANNELS.DIRECTORY_CHANGED_V1, payload => {
      if (payload?.paneId !== paneId || payload.generation !== subscription.generation
        || payload.sourceId !== sourceId || payload.relativePath !== relativePath) return;
      reloadAll();
    });
    return () => {
      off();
      watchDirectory(subscription, null).catch(() => {});
    };
  }, [subscription, paneId, sourceId, relativePath, reloadAll]);

  useLayoutEffect(() => subscribeImageMoves(payload => {
    if (!payload?.moved?.length) return;
    const isCopy = payload.mode === 'copy';
    const fromEntries = [
      ...(Array.isArray(payload.froms) ? payload.froms : []),
      ...(payload.from ? [payload.from] : [])
    ].filter(Boolean);
    const toEntries = [
      ...(Array.isArray(payload.tos) ? payload.tos : []),
      ...(payload.to ? [payload.to] : [])
    ].filter(Boolean);
    if (!toEntries.length && !fromEntries.length) return;
    const affectedEntries = isCopy ? toEntries : [...fromEntries, ...toEntries];
    const paths = affectedEntries.flatMap(entry => [entry.absolute, entry.real]).filter(Boolean);
    invalidateMovedFolderCovers(paths);
    const current = resolvePortableRelativePath(rootPath, relativePath);
    const sameVisit = entry => Boolean(entry) && ((entry.sourceId === sourceId && entry.relativePath === relativePath)
      || current === entry.absolute || current === entry.real);
    if (!isCopy && fromEntries.some(sameVisit)) clearMovedSelection(payload.moved);
    if (affectedEntries.some(sameVisit)
      || paths.some(candidate => getPortableRelativePath(current, candidate) !== null)) {
      // The main process already invalidated these exact locations. Don't
      // flush the global cover cache just to reread the affected panes.
      reload(false);
      reloadOtherFiles();
    }
  }), [sourceId, rootPath, relativePath, clearMovedSelection, reload, reloadOtherFiles]);

  useEffect(() => {
    if (refreshPending) return undefined;
    let active = true;
    let timer;
    const retry = () => {
      if (active) timer = setTimeout(reloadAll, RECONNECT_DELAY);
    };
    if (status === 'error' || (matchesSnapshot && snapshot?.status === 'missing')) {
      watchDirectory(subscription, null).catch(() => {});
      retry();
    } else if (status === 'ready' && matchesSnapshot) {
      watchDirectory(subscription, { sourceId, relativePath })
        .then(ok => { if (!ok) retry(); }, retry);
    }
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [subscription, sourceId, relativePath, status, snapshot, matchesSnapshot, refreshPending, reloadAll]);

  useEffect(() => {
    if (!focused) return undefined;
    const refresh = () => {
      // Reattach even if a volume returned at the same path without a close event.
      watchDirectory(subscription, null).catch(() => {});
      reloadAll();
    };
    window.addEventListener('pav:refresh', refresh);
    return () => window.removeEventListener('pav:refresh', refresh);
  }, [focused, subscription, reloadAll]);
}
