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
  const generation = useRef(0);
  const revision = useRef(null);

  useEffect(() => {
    let alive = true;
    const currentGeneration = ++generation.current;
    setItems([]);
    setTotal(0);
    setLoading(true);
    setError('');
    // 切回已滚过多页的标签时，首个请求覆盖之前已加载的范围。
    const limit = Math.max(PAGE_SIZE, scrollMemory?.grid?.count || 0);
    fetcher({ ...optionsRef.current, offset: 0, limit })
      .then((result) => {
        if (!alive) return;
        revision.current = result.orderInfo?.revision || null;
        setMetadata(result);
        setItems(result.items || []);
        setTotal(result.total || 0);
      })
      .catch((reason) => {
        if (alive) setError(reason?.message || '加载失败');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
      if (generation.current === currentGeneration) generation.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetcher, key, tick, scrollMemory]);

  const loadMore = useCallback(() => {
    setLoading((current) => {
      if (current) return current;
      return current;
    });
    if (loading || items.length >= total) return;
    setLoading(true);
    const currentGeneration = generation.current;
    fetcher({ ...optionsRef.current, offset: items.length, limit: PAGE_SIZE })
      .then((result) => {
        if (generation.current !== currentGeneration) return;
        if ((result.orderInfo?.revision || null) !== revision.current) { setTick(value => value + 1); return; }
        setMetadata(result);
        setItems((prev) => [...prev, ...(result.items || [])]);
        setTotal(result.total || 0);
      })
      .catch((reason) => { if (generation.current === currentGeneration) setError(reason?.message || '加载失败'); })
      .finally(() => { if (generation.current === currentGeneration) setLoading(false); });
  }, [fetcher, items.length, total, loading]);

  const reload = useCallback(() => setTick((value) => value + 1), []);

  return { metadata, items, total, loading, error, loadMore, reload, hasMore: items.length < total };
}
