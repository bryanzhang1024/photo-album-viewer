import React from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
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
