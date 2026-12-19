import { useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import { ScrollMemoryContext } from '../../hooks/useScrollMemory';

const PAGE_SIZE = 60;
const snapshotRevision = result => result.snapshotRevision ?? result.revision ?? null;

async function readSnapshotPrefix(fetchPage, limit, isCurrent, locate = false) {
  let target = limit;
  let items = [];
  let revision = null;
  while (isCurrent()) {
    const metadata = await fetchPage(items.length, target - items.length);
    if (!isCurrent()) return null;
    const nextRevision = snapshotRevision(metadata);
    if (items.length && revision !== nextRevision) {
      items = [];
      continue;
    }
    revision = nextRevision;
    if (locate && !items.length) {
      target = Number.isSafeInteger(metadata.anchorIndex) && metadata.anchorIndex >= 0
        ? Math.max(limit, metadata.anchorIndex + PAGE_SIZE) : limit;
    }
    const page = metadata.items || [];
    for (const item of page) items.push(item);
    const total = page.length ? metadata.total || 0 : items.length;
    if (items.length >= Math.min(target, total)) return { metadata, items, total, revision };
  }
  return null;
}

/** Cos 列表分页：换条件重载，滚到底继续加载；reload 用于 ⌘R 与索引更新后重取。 */
export default function useCosPagedList(fetcher, options, memoryOverride) {
  const parentMemory = useContext(ScrollMemoryContext);
  const scrollMemory = memoryOverride === undefined ? parentMemory : memoryOverride;
  const [metadata, setMetadata] = useState(null);
  const [{ items, total }, setPage] = useState({ items: [], total: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const key = JSON.stringify(options);
  const sessionRef = useRef(null);
  const displayed = useRef(null);

  useLayoutEffect(() => {
    const session = { key, options: optionsRef.current, offset: 0, total: 0, flight: null };
    sessionRef.current = session;
    // A new search/sort must not show stale results, but refreshing the same
    // scope leaves its cached grid (and scroll position) on screen.
    const previous = displayed.current;
    const sameScope = previous?.fetcher === fetcher && previous.key === key && previous.memory === scrollMemory;
    if (!sameScope) {
      displayed.current = null;
      setMetadata(null);
      setPage({ items: [], total: 0 });
    }
    setLoading(true);
    setError('');
    // 切回已滚过多页的标签时，首个请求覆盖之前已加载的范围。
    const limit = Math.max(PAGE_SIZE, scrollMemory?.grid?.count || 0, sameScope ? previous.count : 0);
    const anchorId = scrollMemory?.returnCard?.id;
    const fetchPage = (offset, limit) => fetcher({
      ...session.options, offset, limit, ...(anchorId && !offset ? { anchorId } : {})
    });
    const isCurrent = () => sessionRef.current === session;
    const firstPage = sameScope || anchorId ? readSnapshotPrefix(fetchPage, limit, isCurrent, Boolean(anchorId))
      : fetchPage(0, limit).then(result => ({
        metadata: result, items: result.items || [], total: result.total || 0, revision: snapshotRevision(result)
      }));
    firstPage.then(result => {
      if (!isCurrent() || !result) return;
      session.revision = result.revision;
      session.offset = result.items.length;
      session.total = result.total;
      displayed.current = { fetcher, key, memory: scrollMemory, count: session.offset };
      setMetadata(result.metadata);
      setPage({ items: result.items, total: session.total });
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

  const reload = useCallback((update) => {
    const removedSetId = update?.removedSetId;
    sessionRef.current = null;
    // Remove the visible card immediately, then re-read the same loaded prefix.
    if (removedSetId) {
      setPage(previous => {
        const items = previous.items.filter(item => item.id !== removedSetId);
        return items.length === previous.items.length ? previous : { items, total: Math.max(0, previous.total - 1) };
      });
    }
    setTick(value => value + 1);
  }, []);

  const loadMore = useCallback(() => {
    const session = sessionRef.current;
    if (!session || session.key !== key) return;
    if (session.flight) return session.flight;
    if (session.offset >= session.total) return;
    setLoading(true);
    setError('');
    const isCurrent = () => sessionRef.current === session;
    const fetchPage = (offset, limit) => fetcher({ ...session.options, offset, limit });
    session.flight = Promise.resolve()
      .then(() => fetchPage(session.offset, PAGE_SIZE))
      .then(async (result) => {
        if (!isCurrent()) return;
        if (snapshotRevision(result) !== session.revision) {
          const prefix = await readSnapshotPrefix(fetchPage, session.offset + PAGE_SIZE, isCurrent);
          if (!prefix || !isCurrent()) return;
          session.revision = prefix.revision;
          session.offset = prefix.items.length;
          session.total = prefix.total;
          displayed.current.count = session.offset;
          setMetadata(prefix.metadata);
          setPage({ items: prefix.items, total: session.total });
          return;
        }
        const page = result.items || [];
        session.offset += page.length;
        displayed.current.count = session.offset;
        session.total = page.length ? (result.total || 0) : session.offset;
        setMetadata(result);
        setPage(previous => ({ items: [...previous.items, ...page], total: session.total }));
      })
      .catch((reason) => { if (sessionRef.current === session) setError(reason?.message || '加载失败'); })
      .finally(() => {
        session.flight = null;
        if (sessionRef.current === session) setLoading(false);
      });
    return session.flight;
  }, [fetcher, key]);

  return { metadata, items, total, loading, error, loadMore, reload, hasMore: items.length < total };
}
