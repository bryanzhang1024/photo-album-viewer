import React from 'react';
import { render, renderHook, screen, fireEvent, act, waitFor } from '@testing-library/react';
import VirtualGrid from '../../src/ui/components/VirtualGrid';
import useCosPagedList from '../../src/ui/features/cos/useCosPagedList';
function Harness({ fetcher, query }) { const data = useCosPagedList(fetcher, { query }); return <><button onClick={data.loadMore}>more</button><div data-testid="items">{data.items.map(x => x.id).join(',')}</div></>; }
test('an older load-more response cannot append into a new search', async () => {
  let finishOld;
  const fetcher = jest.fn(options => options.offset > 0 ? new Promise(resolve => { finishOld = resolve; }) : Promise.resolve(options.query === 'old' ? { items: Array.from({ length: 60 }, (_, i) => ({ id: `old${i}` })), total: 61 } : { items: [{ id: 'new' }], total: 1 }));
  const view = render(<Harness fetcher={fetcher} query="old" />);
  await waitFor(() => expect(screen.getByTestId('items').textContent).toContain('old59'));
  fireEvent.click(screen.getByText('more'));
  view.rerender(<Harness fetcher={fetcher} query="new" />);
  await waitFor(() => expect(screen.getByTestId('items').textContent).toBe('new'));
  await act(async () => { finishOld({ items: [{ id: 'stale' }], total: 61 }); });
  expect(screen.getByTestId('items').textContent).toBe('new');
});
test('a rebuilt index during paging reloads the collection instead of mixing versions', async () => {
  let second = false;
  const fetcher = jest.fn(options => {
    if (options.offset) { second = true; return Promise.resolve({ items: [{ id: 'new-tail' }], total: 61, revision: 2 }); }
    return Promise.resolve(second ? { items: [{ id: 'r2-head' }], total: 1, revision: 2 } : { items: Array.from({ length: 60 }, (_, i) => ({ id: `r1-${i}` })), total: 61, revision: 1 });
  });
  render(<Harness fetcher={fetcher} query="same" />);
  await waitFor(() => expect(screen.getByTestId('items').textContent).toContain('r1-59'));
  fireEvent.click(screen.getByText('more'));
  await waitFor(() => expect(screen.getByTestId('items').textContent).toBe('r2-head'));
});

test('a generic snapshot change rereads the entire loaded range and the requested next page', async () => {
  const old = Array.from({ length: 180 }, (_, id) => ({ id }));
  const fresh = [{ id: 'new' }, ...old.slice(0, 150)];
  let data = old;
  const fetcher = jest.fn(async ({ offset, limit }) => ({
    items: data.slice(offset, offset + limit), total: data.length, snapshotRevision: data === old ? 1 : 2
  }));
  const { result } = renderHook(() => useCosPagedList(fetcher, {}));
  await waitFor(() => expect(result.current.items).toHaveLength(60));
  await act(async () => { await result.current.loadMore(); });
  expect(result.current.items).toHaveLength(120);

  data = fresh;
  await act(async () => { await result.current.loadMore(); });
  expect(result.current.items).toEqual(fresh);
  expect(result.current.hasMore).toBe(false);
  expect(fetcher).toHaveBeenLastCalledWith({ offset: 0, limit: 180 });
});

test('a capped prefix reload restarts if a second revision arrives before it finishes', async () => {
  const old = Array.from({ length: 200 }, (_, id) => ({ id }));
  const intermediate = [{ id: 'intermediate' }, ...old];
  const fresh = [{ id: 'fresh' }, ...old];
  let revision = 1;
  const fetcher = jest.fn(async ({ offset, limit }) => {
    if (revision === 2 && offset === 45) revision = 3;
    const items = [old, intermediate, fresh][revision - 1];
    return { items: items.slice(offset, offset + Math.min(limit, 45)), total: items.length, snapshotRevision: revision };
  });
  const { result } = renderHook(() => useCosPagedList(fetcher, {}));
  await waitFor(() => expect(result.current.items).toHaveLength(45));
  await act(async () => { await result.current.loadMore(); });
  expect(result.current.items).toEqual(old.slice(0, 90));

  revision = 2;
  await act(async () => { await result.current.loadMore(); });
  expect(result.current.items).toEqual(fresh.slice(0, 150));
  expect(result.current.hasMore).toBe(true);
  expect(fetcher.mock.calls.slice(2).map(([options]) => options.offset)).toEqual([90, 0, 45, 0, 45, 90, 135]);
});

test('return jump and near-bottom prefetch share one append and reach the last item', async () => {
  const width = jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(500);
  const height = jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400);
  const all = Array.from({ length: 125 }, (_, id) => ({ id, key: id }));
  const fetcher = jest.fn(async ({ offset, limit }) => ({ items: all.slice(offset, offset + limit), total: all.length }));
  function ReturnGrid() {
    const data = useCosPagedList(fetcher, {});
    return <>
      <output data-testid="loaded">{data.items.map(item => item.id).join(',')}</output>
      <VirtualGrid items={data.items} hasMore={data.hasMore} loadingMore={data.loading}
        onLoadMore={data.loadMore} scrollToIndex={124} renderItem={() => null} />
    </>;
  }
  try {
    render(<ReturnGrid />);
    await waitFor(() => expect(screen.getByTestId('loaded')).toHaveTextContent(all.map(item => item.id).join(',')));
    expect(fetcher.mock.calls.map(([options]) => options.offset)).toEqual([0, 60, 120]);
  } finally {
    width.mockRestore();
    height.mockRestore();
  }
});

test('two same-render triggers reuse the in-flight request without duplicating a page', async () => {
  const all = Array.from({ length: 125 }, (_, id) => ({ id }));
  let finishAppend;
  const fetcher = jest.fn(({ offset, limit }) => {
    const result = { items: all.slice(offset, offset + limit), total: all.length };
    return offset === 60 ? new Promise(resolve => { finishAppend = () => resolve(result); }) : Promise.resolve(result);
  });
  const { result } = renderHook(() => useCosPagedList(fetcher, {}));
  await waitFor(() => expect(result.current.items).toHaveLength(60));
  let restore;
  let prefetch;
  await act(async () => {
    restore = result.current.loadMore();
    prefetch = result.current.loadMore();
  });
  expect(fetcher.mock.calls.map(([options]) => options.offset)).toEqual([0, 60]);
  expect(prefetch).toBe(restore);
  await act(async () => { finishAppend(); });
  await act(async () => { await result.current.loadMore(); });
  expect(result.current.items).toEqual(all);
  expect(fetcher.mock.calls.map(([options]) => options.offset)).toEqual([0, 60, 120]);
});

test('a late card location cannot resize or replace a newer search', async () => {
  let finishLocation;
  const oldMemory = { grid: { count: 60 }, returnCard: { id: 'old-card' } };
  const fetcher = jest.fn(options => options.anchorId
    ? new Promise(resolve => { finishLocation = resolve; })
    : Promise.resolve({ items: [{ id: 'new' }], total: 1 }));
  const { result, rerender } = renderHook(
    ({ query, memory }) => useCosPagedList(fetcher, { query }, memory),
    { initialProps: { query: 'old', memory: oldMemory } }
  );
  expect(fetcher).toHaveBeenCalledWith({ query: 'old', anchorId: 'old-card', offset: 0, limit: 60 });
  rerender({ query: 'new', memory: null });
  await waitFor(() => expect(result.current.items).toEqual([{ id: 'new' }]));
  await act(async () => finishLocation({ items: [{ id: 'old' }], total: 150, anchorIndex: 100 }));
  expect(result.current.items).toEqual([{ id: 'new' }]);
  expect(fetcher).toHaveBeenCalledTimes(2);
});
