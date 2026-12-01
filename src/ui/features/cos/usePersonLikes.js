import { useCallback, useEffect, useRef, useState } from 'react';
import { getPersonState, setPersonLiked } from '../../data/cos';
import { CHANNELS } from '../../data/ipc';

export default function usePersonLikes(enabled) {
  const [state, setState] = useState(null);
  const [readError, setReadError] = useState('');
  const [actionFailure, setActionFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const request = useRef(0);

  const reload = useCallback(async () => {
    const current = ++request.current;
    try {
      const value = await getPersonState();
      if (current !== request.current) return;
      setState(value);
      setReadError('');
      return value?.metadataError === undefined ? !value?.error : !value.metadataError;
    } catch (error) {
      if (current === request.current) setReadError(error.message);
      return false;
    }
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    reload();
    const off = window.electronAPI?.on?.(CHANNELS.COS_LIBRARY_UPDATED, (payload) => {
      if (!payload?.refreshing) reload();
    });
    return () => {
      request.current += 1;
      if (typeof off === 'function') off();
    };
  }, [enabled, reload]);

  const resolveId = id => state?.personIds?.[id] || id;
  const isLiked = (id, fallback = false) => Array.isArray(state?.likedIds) ? state.likedIds.includes(resolveId(id)) : fallback;
  const toggle = async (id, current) => {
    if (busy) return;
    setBusy(true);
    setActionFailure(null);
    try {
      const value = await setPersonLiked(resolveId(id), !current);
      request.current += 1;
      setState(value);
      window.dispatchEvent(new Event('pav:people-updated'));
    } catch {
      setActionFailure({ id, message: current ? '未能取消置顶，请重试。' : '未能置顶人物，请重试。' });
    } finally {
      setBusy(false);
    }
  };
  // The person-state endpoint owns synchronization diagnostics, even when the
  // current sort does not request source-order metadata.
  const reason = readError || (state?.metadataError === undefined ? state?.error : state.metadataError);
  return {
    isLiked, toggle, busy, reload, actionFailure,
    syncProblem: reason ? { reason, readAt: state?.readAt } : null,
    count: Array.isArray(state?.likedIds) ? state.likedIds.length : null
  };
}
