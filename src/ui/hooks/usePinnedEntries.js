import { useEffect, useRef, useState } from 'react';
import * as pins from '../data/pinnedEntries';

export default function usePinnedEntries(sources, showNotice) {
  const [snapshot, setSnapshot] = useState(null);
  const [loadError, setLoadError] = useState('');
  const request = useRef(0);
  const current = useRef(null);

  const accept = (next) => {
    if (!Number.isSafeInteger(next?.revision) || !Array.isArray(next.entries)) return;
    if (current.current && next.revision < current.current.revision) return;
    current.current = next;
    setSnapshot(next);
    setLoadError('');
  };

  const refresh = async () => {
    const id = ++request.current;
    try {
      const next = await pins.list();
      if (id === request.current) accept(next);
      return next;
    } catch (error) {
      if (id === request.current) setLoadError(error.message);
      return null;
    }
  };

  useEffect(() => {
    const off = pins.subscribe(accept);
    window.addEventListener('focus', refresh);
    window.addEventListener('pav:refresh', refresh);
    return () => {
      off();
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pav:refresh', refresh);
    };
  }, []);

  useEffect(() => {
    void refresh();
    return () => { request.current += 1; };
  }, [sources]);

  const mutate = async (action, revision = current.current?.revision) => {
    try {
      if (revision == null) {
        showNotice('常驻入口尚未加载，请重试。');
        return;
      }
      const response = await pins.mutate({ ...action, revision });
      accept(response?.snapshot);
      if (!response?.ok) showNotice(response?.error || '无法修改常驻入口');
    } catch (error) {
      showNotice(error.message || '无法修改常驻入口');
    }
  };

  return { entries: snapshot?.entries || [], revision: snapshot?.revision, loadError, refresh, mutate };
}
