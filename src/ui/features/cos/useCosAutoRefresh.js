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
  const rebuilding = useRef(false);
  const reloadWhenIdle = useCallback(() => {
    if (!rebuilding.current) reload();
  }, [reload]);
  const refreshIndex = useCallback(async () => {
    if (rebuilding.current) return;
    rebuilding.current = true;
    try {
      await refresh();
    } catch (error) {
      window.alert(error?.message || '刷新索引失败');
    } finally {
      rebuilding.current = false;
      reload();
    }
  }, [reload]);
  useCosAutoRefresh(reloadWhenIdle, refreshIndex);
}
