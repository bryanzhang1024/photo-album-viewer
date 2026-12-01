import { useCallback, useEffect, useRef } from 'react';
import { refresh } from '../../data/cos';
import { CHANNELS } from '../../data/ipc';

/**
 * 后台重建完成时重取索引；手动刷新可以使用页面自己的扫描范围。
 */
export default function useCosAutoRefresh(reload, onManualRefresh = reload) {
  useEffect(() => {
    const onRefresh = () => reload?.();
    const onCommand = () => onManualRefresh?.();
    const onLibraryUpdated = (payload) => {
      if (!payload?.refreshing) onRefresh();
    };
    const onProgress = (payload) => {
      if (payload?.done) onRefresh();
    };
    window.addEventListener('pav:refresh', onCommand);
    window.addEventListener('pav:people-updated', onRefresh);
    const api = window.electronAPI;
    const offProgress = api?.on?.(CHANNELS.COS_INDEX_PROGRESS, onProgress);
    const offUpdated = api?.on?.(CHANNELS.COS_LIBRARY_UPDATED, onLibraryUpdated);
    return () => {
      window.removeEventListener('pav:people-updated', onRefresh);
      window.removeEventListener('pav:refresh', onCommand);
      if (typeof offProgress === 'function') offProgress();
      else api?.removeListener?.(CHANNELS.COS_INDEX_PROGRESS, onProgress);
      if (typeof offUpdated === 'function') offUpdated();
      else api?.removeListener?.(CHANNELS.COS_LIBRARY_UPDATED, onLibraryUpdated);
    };
  }, [reload, onManualRefresh]);
}

export function useCosIndexAutoRefresh(reload) {
  const rebuilding = useRef(null);
  const reloadWhenIdle = useCallback(() => {
    if (!rebuilding.current) reload();
  }, [reload]);
  const refreshIndex = useCallback(() => {
    if (!rebuilding.current) {
      rebuilding.current = refresh().finally(() => {
        rebuilding.current = null;
        reload();
      });
    }
    return rebuilding.current;
  }, [reload]);
  const refreshFromMenu = useCallback(() => {
    refreshIndex().catch(() => window.alert('刷新图库失败，请重试。'));
  }, [refreshIndex]);
  useCosAutoRefresh(reloadWhenIdle, refreshFromMenu);
  return refreshIndex;
}
