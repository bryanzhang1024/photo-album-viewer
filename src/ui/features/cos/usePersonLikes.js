import { useCallback, useEffect, useState } from 'react';
import { getPersonState, setPersonLiked } from '../../data/cos';
import { CHANNELS } from '../../data/ipc';

export default function usePersonLikes() {
  const [state, setState] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const reload = useCallback(() => getPersonState().then(value => { setState(value); }).catch(e => setError(e.message)), []);
  useEffect(() => {
    let alive = true;
    getPersonState().then(value => { if (alive) setState(value); }).catch(e => { if (alive) setError(e.message); });
    const off = window.electronAPI?.on?.(CHANNELS.COS_LIBRARY_UPDATED, () => { if (alive) reload(); });
    return () => { alive = false; if (typeof off === 'function') off(); };
  }, [reload]);
  const resolveId = id => state?.personIds?.[id] || id;
  const isLiked = (id, fallback = false) => Array.isArray(state?.likedIds) ? state.likedIds.includes(resolveId(id)) : fallback;
  const toggle = async (id, current) => {
    if (busy) return;
    setBusy(true); setError('');
    try { setState(await setPersonLiked(resolveId(id), !current)); window.dispatchEvent(new Event('pav:people-updated')); }
    catch (e) { setError(`喜欢未保存：${e.message}`); }
    finally { setBusy(false); }
  };
  return { isLiked, toggle, busy, error: error || state?.error || '', count: Array.isArray(state?.likedIds) ? state.likedIds.length : null };
}
