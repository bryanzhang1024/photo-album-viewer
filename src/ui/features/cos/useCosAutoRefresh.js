import { useCallback, useEffect, useRef, useState } from 'react';
import { refresh } from '../../data/cos';
import { CHANNELS, subscribe } from '../../data/ipc';

export const isCosIndexReady = (payload) => payload?.type === 'index-ready';

export default function useCosAutoRefresh(reload, onManualRefresh = reload, { setId, includePeople = false } = {}) {
  useEffect(() => {
    const onRefresh = () => reload?.();
    const onCommand = () => onManualRefresh?.();
    const offIndex = subscribe(CHANNELS.COS_LIBRARY_UPDATED, (payload) => {
      if (isCosIndexReady(payload)) onRefresh();
    });
    const offSet = subscribe(CHANNELS.COS_SET_UPDATED, (payload) => {
      if (!setId || payload?.setId === setId) onRefresh();
    });
    // People changes can alter list membership/order but not the contents of an open album.
    const offPeople = includePeople ? subscribe(CHANNELS.COS_PERSON_STATE_UPDATED, onRefresh) : null;
    window.addEventListener('pav:refresh', onCommand);
    return () => {
      window.removeEventListener('pav:refresh', onCommand);
      offIndex();
      offSet();
      offPeople?.();
    };
  }, [reload, onManualRefresh, setId, includePeople]);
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
  useCosAutoRefresh(reload, refreshFromMenu, { includePeople: true });
  return { refreshIndex, refreshError };
}
