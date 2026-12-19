import { useEffect } from 'react';
import { usePaneCommandOwner } from '../../hooks/usePaneLayout';
import { CHANNELS, subscribe } from '../../data/ipc';

export const isCosIndexReady = (payload) => payload?.type === 'index-ready';

export default function useCosAutoRefresh(reload, onManualRefresh = reload, { setId, includePeople = false, includeCharacters = false } = {}) {
  const focused = usePaneCommandOwner();
  useEffect(() => {
    const onRefresh = (payload) => reload?.(payload);
    const onCommand = () => { if (focused) onManualRefresh?.(); };
    const offIndex = subscribe(CHANNELS.COS_LIBRARY_UPDATED, (payload) => {
      if (isCosIndexReady(payload)) onRefresh(payload);
    });
    const offSet = subscribe(CHANNELS.COS_SET_UPDATED, (payload) => {
      if (!setId || payload?.setId === setId || payload?.removedSetId === setId) onRefresh(payload);
    });
    // People changes can alter list membership/order but not the contents of an open album.
    const offPeople = includePeople ? subscribe(CHANNELS.COS_PERSON_STATE_UPDATED, onRefresh) : null;
    const offCharacters = includeCharacters ? subscribe(CHANNELS.COS_CHARACTER_PIN_STATE_UPDATED, onRefresh) : null;
    window.addEventListener('pav:refresh', onCommand);
    return () => {
      window.removeEventListener('pav:refresh', onCommand);
      offIndex();
      offSet();
      offPeople?.();
      offCharacters?.();
    };
  }, [reload, onManualRefresh, setId, includePeople, includeCharacters, focused]);
}
