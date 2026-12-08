import { useCallback, useEffect, useRef, useState } from 'react';
import { getPersonState, setPersonLiked } from '../../data/cos';
import { CHANNELS, subscribe } from '../../data/ipc';
import { isCosIndexReady } from './useCosAutoRefresh';

export default function usePersonLikes(enabled) {
  const [state, setState] = useState(null);
  const [readError, setReadError] = useState('');
  const [actionFailure, setActionFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const request = useRef(0);

  const reload = useCallback(async (retry = false) => {
    const current = ++request.current;
    try {
      const value = await getPersonState(retry ? { reload: true } : undefined);
      if (current !== request.current) return;
      setState(value);
      setReadError('');
    } catch (error) {
      if (current === request.current) setReadError(error.message);
      if (retry) throw error;
    }
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    reload();
    const offIndex = subscribe(CHANNELS.COS_LIBRARY_UPDATED, (payload) => {
      if (isCosIndexReady(payload)) reload();
    });
    const offPeople = subscribe(CHANNELS.COS_PERSON_STATE_UPDATED, (payload) => {
      request.current += 1;
      setState(payload);
      setReadError('');
    });
    return () => {
      request.current += 1;
      offIndex();
      offPeople();
    };
  }, [enabled, reload]);

  const resolveId = id => state?.personIds?.[id] || id;
  const isLiked = (id, fallback = false) => Array.isArray(state?.likedIds) ? state.likedIds.includes(resolveId(id)) : fallback;
  const toggle = async (id, current) => {
    if (busy) return;
    setBusy(true);
    setActionFailure(null);
    const currentRequest = ++request.current;
    try {
      const value = await setPersonLiked(resolveId(id), !current);
      if (currentRequest === request.current) setState(value);
    } catch {
      setActionFailure({ id, message: current ? '未能取消置顶，请重试。' : '未能置顶人物，请重试。' });
    } finally {
      setBusy(false);
    }
  };
  return {
    isLiked, toggle, busy, actionFailure, retry: () => reload(true),
    syncProblem: {
      metadata: readError || state?.metadataError,
      personal: state?.personalError
    },
    count: Array.isArray(state?.likedIds) ? state.likedIds.length : null
  };
}
