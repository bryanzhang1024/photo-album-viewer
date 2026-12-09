import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import CosEntityPage from '../../src/ui/features/cos/CosEntityPage';
import CosSetListPage from '../../src/ui/features/cos/CosSetListPage';
test('人物置顶星标独立操作，不打开卡片；筛选向主进程请求完整置顶集合', async () => {
  window.localStorage.clear(); let liked = true;
  const invoke = jest.fn(async (channel, ...args) => {
    if (channel === 'cos-get-person-state') return { likedIds: liked ? ['person:a'] : [] };
    if (channel === 'cos-set-person-liked') { liked = args[1]; return { likedIds: liked ? ['person:a'] : [] }; }
    if (channel === 'cos-list-cosers') return { items: [{ id: 'person:a', name: 'A', setCount: 1, liked }], total: 1, likedCount: Number(liked) };
    return null;
  });
  window.electronAPI = { invoke }; window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  const open = jest.fn();render(<CosEntityPage kind="cosers" onOpenEntity={open} />);
  fireEvent.click(await screen.findByRole('button', { name: '已置顶' }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('cos-set-person-liked', 'person:a', false));
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /已置顶 \d/ }));
  await waitFor(() => expect(invoke.mock.calls.some(([c, o]) => c === 'cos-list-cosers' && o.likedOnly === true)).toBe(true));
});

test('人物套图页保留置顶和取消置顶', async () => {
  const person = { id: 'person:a', name: 'A' };
  const invoke = jest.fn(async (channel, id, liked) => {
    if (channel === 'cos-get-person-state') return { likedIds: [] };
    if (channel === 'cos-set-person-liked') return { likedIds: liked ? [id] : [] };
    if (channel === 'cos-list-sets') return { items: [], total: 0 };
    if (channel === 'cos-get-status') return { state: 'ready', roots: [{ id: 'cos', status: 'online' }], summary: { setCount: 1 } };
    return null;
  });
  window.electronAPI = { invoke };
  render(<CosSetListPage viewKind="cosers" entity={person} />);
  await screen.findByText('还没有套图');

  fireEvent.click(screen.getByRole('button', { name: '置顶人物' }));
  const pinned = await screen.findByRole('button', { name: '已置顶' });
  expect(pinned).toHaveAttribute('aria-pressed', 'true');
  expect(invoke).toHaveBeenCalledWith('cos-set-person-liked', person.id, true);

  fireEvent.click(pinned);
  expect(await screen.findByRole('button', { name: '置顶人物' })).toHaveAttribute('aria-pressed', 'false');
  expect(invoke).toHaveBeenCalledWith('cos-set-person-liked', person.id, false);
});
