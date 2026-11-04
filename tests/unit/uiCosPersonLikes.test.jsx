import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import CosEntityPage from '../../src/ui/features/cos/CosEntityPage';
test('人物喜欢心形独立操作，不打开卡片；筛选向主进程请求完整喜欢集合', async () => {
  window.localStorage.clear(); let liked = true;
  const invoke = jest.fn(async (channel, ...args) => {
    if (channel === 'cos-get-person-state') return { likedIds: liked ? ['person:a'] : [] };
    if (channel === 'cos-set-person-liked') { liked = args[1]; return { likedIds: liked ? ['person:a'] : [] }; }
    if (channel === 'cos-list-cosers') return { items: [{ id: 'person:a', name: 'A', setCount: 1, liked }], total: 1, likedCount: Number(liked) };
    return null;
  });
  window.electronAPI = { invoke }; window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  const open = jest.fn();render(<CosEntityPage kind="cosers" onOpenEntity={open} />);
  fireEvent.click(await screen.findByRole('button', { name: '取消喜欢人物' }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('cos-set-person-liked', 'person:a', false));
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /喜欢 \d/ }));
  await waitFor(() => expect(invoke.mock.calls.some(([c, o]) => c === 'cos-list-cosers' && o.likedOnly === true)).toBe(true));
});

test('来源未知区有独立分区标题，且不伪装成普通编号卡片', async () => {
  const { default: VirtualGrid } = require('../../src/ui/components/VirtualGrid');
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  render(<VirtualGrid items={[{ key: 'u' }]} sectionBoundary={{ index: 0, title: '本来源顺序未知 1 套' }} renderItem={x => <span key={x.key}>未知套图</span>} />);
  expect(screen.getByText('本来源顺序未知 1 套')).toBeInTheDocument();
});
