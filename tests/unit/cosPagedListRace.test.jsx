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
test('a changed source release during paging reloads the collection instead of mixing versions', async () => {
  let second = false;
  const fetcher = jest.fn(options => {
    if (options.offset) { second = true; return Promise.resolve({ items: [{ id: 'new-tail' }], total: 61, orderInfo: { revision: 'r2' } }); }
    return Promise.resolve(second ? { items: [{ id: 'r2-head' }], total: 1, orderInfo: { revision: 'r2' } } : { items: Array.from({ length: 60 }, (_, i) => ({ id: `r1-${i}` })), total: 61, orderInfo: { revision: 'r1' } });
  });
  render(<Harness fetcher={fetcher} query="same" />);
  await waitFor(() => expect(screen.getByTestId('items').textContent).toContain('r1-59'));
  fireEvent.click(screen.getByText('more'));
  await waitFor(() => expect(screen.getByTestId('items').textContent).toBe('r2-head'));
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
