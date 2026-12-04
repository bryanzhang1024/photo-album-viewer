import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ScrollMemoryContext } from '../../hooks/useScrollMemory';

const PAGE_SIZE = 60;

/** Cos 列表分页：换条件重载，滚到底继续加载；reload 用于 ⌘R 与索引更新后重取。 */
export default function useCosPagedList(fetcher, options, memoryOverride) {
  const parentMemory = useContext(ScrollMemoryContext);
  const scrollMemory = memoryOverride === undefined ? parentMemory : memoryOverride;
  const [metadata, setMetadata] = useState(null);
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const key = JSON.stringify(options);
  const sessionRef = useRef(null);

  useEffect(() => {
    const session = { key, options: optionsRef.current, offset: 0, total: 0, flight: null };
    sessionRef.current = session;
    setItems([]);
    setTotal(0);
    setLoading(true);
    setError('');
    // 切回已滚过多页的标签时，首个请求覆盖之前已加载的范围。
    const limit = Math.max(PAGE_SIZE, scrollMemory?.grid?.count || 0);
    fetcher({ ...session.options, offset: 0, limit })
      .then((result) => {
        if (sessionRef.current !== session) return;
        const firstPage = result.items || [];
        session.revision = result.orderInfo?.revision ?? null;
        session.offset = firstPage.length;
        session.total = result.total || 0;
        setMetadata(result);
        setItems(firstPage);
        setTotal(session.total);
      })
      .catch((reason) => {
        if (sessionRef.current === session) setError(reason?.message || '加载失败');
      })
      .finally(() => {
        if (sessionRef.current === session) setLoading(false);
      });
    return () => {
      if (sessionRef.current === session) sessionRef.current = null;
    };
  }, [fetcher, key, tick, scrollMemory]);

  const reload = useCallback(() => {
    sessionRef.current = null;
    setTick(value => value + 1);
  }, []);

  const loadMore = useCallback(() => {
    const session = sessionRef.current;
    if (!session || session.key !== key) return;
    if (session.flight) return session.flight;
    if (session.offset >= session.total) return;
    setLoading(true);
    setError('');
    session.flight = Promise.resolve()
      .then(() => fetcher({ ...session.options, offset: session.offset, limit: PAGE_SIZE }))
      .then((result) => {
        if (sessionRef.current !== session) return;
        if ((result.orderInfo?.revision ?? null) !== session.revision) {
          reload();
          return;
        }
        const page = result.items || [];
        session.offset += page.length;
        session.total = page.length ? (result.total || 0) : session.offset;
        setMetadata(result);
        setItems(previous => [...previous, ...page]);
        setTotal(session.total);
      })
      .catch((reason) => { if (sessionRef.current === session) setError(reason?.message || '加载失败'); })
      .finally(() => {
        session.flight = null;
        if (sessionRef.current === session) setLoading(false);
      });
    return session.flight;
  }, [fetcher, key, reload]);

  return { metadata, items, total, loading, error, loadMore, reload, hasMore: items.length < total };
}
