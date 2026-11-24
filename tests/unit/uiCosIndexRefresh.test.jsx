import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import CosHomePage from '../../src/ui/features/cos/CosHomePage';
import CosEntityPage from '../../src/ui/features/cos/CosEntityPage';
import CosSetListPage from '../../src/ui/features/cos/CosSetListPage';
import { CHANNELS } from '../../src/ui/data/ipc';

function installApi(handler) {
  const listeners = new Map();
  window.electronAPI = {
    platform: 'darwin',
    invoke: jest.fn(async (channel, ...args) => handler(channel, ...args)),
    on: (channel, listener) => {
      listeners.set(channel, listener);
      return () => listeners.delete(channel);
    }
  };
  return (channel, payload) => listeners.get(channel)?.(payload);
}

const root = { id: 'root-1', label: '图库', status: 'online' };
const homeStatus = (setCount, extra = {}) => ({
  state: 'ready',
  roots: [root],
  summary: { setCount, imageCount: setCount, characterCount: 0, coserCount: 0 },
  ...extra
});

test('the Cos home clears background progress and reloads totals and recent sets on library update', async () => {
  let finished = false;
  const emit = installApi(channel => {
    if (channel === CHANNELS.COS_GET_STATUS) return homeStatus(finished ? 2 : 1);
    if (channel === CHANNELS.COS_LIST_SETS) {
      return { items: [{ id: 'one', displayName: finished ? '刚入库' : '旧入库' }] };
    }
    return { items: [] };
  });
  render(<CosHomePage />);
  expect(await screen.findByText('旧入库')).toBeInTheDocument();
  act(() => emit(CHANNELS.COS_INDEX_PROGRESS, { processed: 1, total: 2 }));
  expect(screen.getByText('正在建立索引')).toBeInTheDocument();

  finished = true;
  act(() => emit(CHANNELS.COS_LIBRARY_UPDATED, { refreshing: false }));

  expect(await screen.findByText('刚入库')).toBeInTheDocument();
  expect(screen.getByText('2 套 · 2 张图片')).toBeInTheDocument();
  expect(screen.queryByText('正在建立索引')).not.toBeInTheDocument();
});

test('the Cos home shows a configured root read failure and can retry it', async () => {
  let failed = true;
  installApi(channel => {
    if (channel === CHANNELS.COS_GET_STATUS) return failed
      ? homeStatus(0, { state: 'partial', errors: [{ rootId: root.id, relativePath: '', code: 'EACCES', message: '权限被拒绝' }] })
      : homeStatus(1);
    if (channel === CHANNELS.COS_REFRESH) failed = false;
    return { items: [] };
  });
  render(<CosHomePage />);
  expect(await screen.findByText(/权限被拒绝/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '添加根目录' })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(await screen.findByText('1 套 · 1 张图片')).toBeInTheDocument();
  expect(screen.queryByText(/权限被拒绝/)).not.toBeInTheDocument();
});

test.each([
  ['首页', <CosHomePage />, CHANNELS.COS_LIST_SETS],
  ['套图列表', <CosSetListPage viewKind="all" />, CHANNELS.COS_LIST_SETS],
  ['角色列表', <CosEntityPage kind="characters" />, CHANNELS.COS_LIST_CHARACTERS]
])('%s 的手动刷新先重建索引，再读取新条目', async (_page, component, listChannel) => {
  let rebuilt = false;
  installApi(channel => {
    if (channel === CHANNELS.COS_REFRESH) rebuilt = true;
    if (channel === CHANNELS.COS_GET_STATUS) return homeStatus(1);
    if (channel === listChannel) {
      const name = rebuilt ? '新条目' : '旧条目';
      return { items: [{ id: 'one', name, displayName: name, setCount: 1 }], total: 1 };
    }
    return { items: [] };
  });
  render(component);
  expect(await screen.findByText('旧条目')).toBeInTheDocument();

  act(() => window.dispatchEvent(new Event('pav:refresh')));

  expect(await screen.findByText('新条目')).toBeInTheDocument();
  expect(window.electronAPI.invoke).toHaveBeenCalledWith(CHANNELS.COS_REFRESH);
});
