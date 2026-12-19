import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import CosEntityPage from '../../src/ui/features/cos/CosEntityPage';
import CosSetListPage from '../../src/ui/features/cos/CosSetListPage';
import { PagePreferencesContext, ScrollMemoryContext } from '../../src/ui/hooks/useScrollMemory';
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

test('署名排序可切换、记忆方向，且分别恢复置顶筛选与各排序位置', async () => {
  window.localStorage.clear();
  const invoke = jest.fn(async (channel) => {
    if (channel === 'cos-get-person-state') return { likedIds: ['person:a'] };
    if (channel === 'cos-list-cosers') {
      return { items: [{ id: 'person:a', name: '署名甲', setCount: 4, liked: true }], total: 1, likedCount: 1 };
    }
    return null;
  });
  window.electronAPI = { invoke };
  const preferences = { onChange: jest.fn() };
  const memory = { variants: {
    'people:false': { grid: { count: 75 } },
    'people:false:setCount:desc': { grid: { count: 88 } },
    'people:true:setCount:asc': { grid: { count: 95 } }
  } };
  const page = () => (
    <PagePreferencesContext.Provider value={preferences}>
      <ScrollMemoryContext.Provider value={memory}><CosEntityPage kind="cosers" /></ScrollMemoryContext.Provider>
    </PagePreferencesContext.Provider>
  );
  const expectRequest = async (sortBy, sortDirection, likedOnly, limit) => {
    await waitFor(() => expect(invoke.mock.calls.filter(([channel]) => channel === 'cos-list-cosers').at(-1)[1])
      .toMatchObject({ sortBy, sortDirection, likedOnly, groupSingletons: true, limit }));
    await screen.findByText('署名甲');
  };
  const view = render(page());
  await expectRequest('name', 'asc', false, 75);
  const capture = jest.fn(() => preferences.cosSort);
  window.addEventListener('pav:capture-scroll', capture, { once: true });
  fireEvent.change(screen.getByRole('combobox', { name: '排序' }), { target: { value: 'setCount' } });
  expect(capture).toHaveReturnedWith({ field: 'name', direction: 'asc' });
  await expectRequest('setCount', 'desc', false, 88);
  fireEvent.click(screen.getByRole('button', { name: '降序，点击改为升序' }));
  await expectRequest('setCount', 'asc', false, 60);
  fireEvent.click(screen.getByRole('button', { name: '已置顶 1' }));
  await expectRequest('setCount', 'asc', true, 95);
  const sortKey = 'pav.cos.sort.v1:entities:cosers';
  expect(JSON.parse(window.localStorage.getItem(sortKey))).toEqual({ field: 'setCount', direction: 'asc' });
  view.unmount();

  window.localStorage.removeItem(sortKey);
  render(page());
  await expectRequest('setCount', 'asc', true, 95);
  expect(screen.getByRole('combobox', { name: '排序' })).toHaveValue('setCount');
});
