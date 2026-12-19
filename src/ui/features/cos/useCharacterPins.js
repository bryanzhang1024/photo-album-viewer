import { useCallback, useEffect, useRef, useState } from 'react';
import { getCharacterPinState, setCharacterPinned } from '../../data/cos';
import { CHANNELS, subscribe } from '../../data/ipc';
import { isCosIndexReady } from './useCosAutoRefresh';

export default function useCharacterPins(enabled) {
  const [state, setState] = useState(null);
  const [readError, setReadError] = useState('');
  const [actionFailure, setActionFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const revision = useRef(-1);
  const request = useRef(0);
  const lifetime = useRef(0);

  const accept = useCallback(value => {
    if (!Number.isSafeInteger(value?.revision) || value.revision < revision.current) return false;
    revision.current = value.revision;
    setState(value);
    setReadError('');
    return true;
  }, []);

  const reload = useCallback(async (retry = false) => {
    const current = ++request.current;
    const generation = lifetime.current;
    try {
      const value = await getCharacterPinState(retry ? { reload: true } : undefined);
      if (generation !== lifetime.current) return;
      if (accept(value) && retry && value.error) throw new Error(value.error);
    } catch (error) {
      if (current === request.current) setReadError(error.message);
      if (retry) throw error;
    }
  }, [accept]);

  useEffect(() => {
    if (!enabled) return undefined;
    const offIndex = subscribe(CHANNELS.COS_LIBRARY_UPDATED, (payload) => {
      if (isCosIndexReady(payload)) reload();
    });
    const offCharacters = subscribe(CHANNELS.COS_CHARACTER_PIN_STATE_UPDATED, (payload) => {
      if (accept(payload)) request.current += 1;
    });
    reload();
    return () => {
      lifetime.current += 1;
      request.current += 1;
      offIndex();
      offCharacters();
    };
  }, [enabled, reload, accept]);

  const isPinned = (id, fallback = false) => state?.loaded ? state.pinnedIds.includes(id) : fallback;
  const toggle = async (id, current) => {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    setActionFailure(null);
    const generation = lifetime.current;
    try {
      const value = await setCharacterPinned(id, !current);
      if (generation === lifetime.current && accept(value)) request.current += 1;
    } catch {
      if (generation === lifetime.current) {
        setActionFailure({ id, message: current ? '未能取消置顶，请重试。' : '未能置顶角色，请重试。' });
      }
    } finally {
      writing.current = false;
      setBusy(false);
    }
  };

  return {
    isPinned, toggle, busy, actionFailure, retry: () => reload(true),
    syncProblem: { personal: readError || state?.error },
    count: state?.loaded ? state.pinnedIds.length : null,
    loaded: state?.loaded === true
  };
}
