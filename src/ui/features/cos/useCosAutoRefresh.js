import { useCallback, useEffect, useRef, useState } from 'react';
import { refresh } from '../../data/cos';
import { CHANNELS, subscribe } from '../../data/ipc';

/** Status is the only reload signal; progress is for display, not invalidation. */
export default function useCosAutoRefresh(reload, onManualRefresh = reload) {
  useEffect(() => {
    const onRefresh = () => reload?.();
    const onCommand = () => onManualRefresh?.();
    const offUpdated = subscribe(CHANNELS.COS_LIBRARY_UPDATED, (payload) => {
      if (payload?.refreshing === false) onRefresh();
    });
    window.addEventListener('pav:refresh', onCommand);
    window.addEventListener('pav:people-updated', onRefresh);
    return () => {
      window.removeEventListener('pav:people-updated', onRefresh);
      window.removeEventListener('pav:refresh', onCommand);
      offUpdated();
    };
  }, [reload, onManualRefresh]);
}

export function useCosIndexAutoRefresh(reload) {
  const rebuilding = useRef(null);
  const [refreshError, setRefreshError] = useState('');
  const refreshIndex = useCallback(() => {
    if (!rebuilding.current) {
      setRefreshError('');
      rebuilding.current = refresh().finally(() => { rebuilding.current = null; });
    }
    return rebuilding.current;
  }, []);
  const refreshFromMenu = useCallback(() => {
    refreshIndex().catch(() => setRefreshError('刷新图库失败，请重试。'));
  }, [refreshIndex]);
  useCosAutoRefresh(reload, refreshFromMenu);
  return { refreshIndex, refreshError };
}
