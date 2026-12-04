import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import PageHeader from '../../src/ui/shell/PageHeader';
import CosSetListPage from '../../src/ui/features/cos/CosSetListPage';
import FavoritesPage from '../../src/ui/features/favorites/FavoritesPage';

const reason = '资料哈希与发布回执不符';
const readAt = '2026-11-22T01:25:01.999Z';
const entity = { id: 'person:baiye', name: '白烨' };

function installCos(readError, knownCount = 0) {
  const failure = { error: readError, readAt };
  const listeners = new Set();
  window.electronAPI = {
    on(channel, listener) {
      if (channel !== 'cos-library-updated') return undefined;
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    invoke: jest.fn(async (channel) => {
      if (channel === 'cos-get-person-state') return failure;
      if (channel === 'cos-list-sets') return {
        items: [{ id: 'set:1', displayName: '未知套图' }], total: 1,
        orderInfo: { knownCount, unknownCount: 1, sources: [], ...failure }
      };
      if (channel === 'cos-refresh') {
        failure.error = null;
        listeners.forEach(listener => listener({ type: 'index-ready', refreshing: false }));
        return {};
      }
      return {};
    })
  };
}

beforeEach(() => window.localStorage.clear());

test('没有面包屑时标题不是第二段', () => {
  render(<PageHeader title="Cos 图库" />);
  expect(screen.queryByText('›')).not.toBeInTheDocument();
});

test('署名页只显示一个资料入口，技术详情默认折叠，重试重新读取资料', async () => {
  installCos(reason);
  render(<CosSetListPage viewKind="cosers" entity={entity} />);
  const status = await screen.findByRole('button', { name: '顺序资料未更新' });
  expect(screen.getAllByRole('button', { name: '顺序资料未更新' })).toHaveLength(1);
  expect(screen.queryByText(reason)).not.toBeInTheDocument();
  fireEvent.click(status);
  expect(screen.getByText(/缓存/)).toBeVisible();
  expect(screen.getByText('查看技术详情').parentElement).not.toHaveAttribute('open');
  fireEvent.click(screen.getByText('查看技术详情'));
  expect(screen.getByText(reason)).toBeVisible();
  expect(screen.getByText(readAt)).toBeVisible();
  window.electronAPI.invoke.mockClear();
  fireEvent.click(screen.getByRole('button', { name: '立即重试' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: '顺序资料未更新' })).not.toBeInTheDocument());
  expect(window.electronAPI.invoke).toHaveBeenCalledWith('cos-refresh');
  expect(window.electronAPI.invoke.mock.calls.filter(([channel]) => channel === 'cos-get-person-state')).toHaveLength(1);
});

test.each(['all', 'characters'])('%s 列表不显示署名同步错误', async (viewKind) => {
  installCos(reason);
  render(<CosSetListPage viewKind={viewKind} />);
  await screen.findByText('未知套图');
  expect(screen.queryByText(reason)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '顺序资料未更新' })).not.toBeInTheDocument();
  expect(window.electronAPI.invoke).not.toHaveBeenCalledWith('cos-get-person-state');
});

test('全未知时只在排序入口解释实际顺序', async () => {
  installCos(null);
  render(<CosSetListPage viewKind="cosers" entity={entity} />);
  await screen.findByText('未知套图');
  expect(screen.queryByText(/本来源顺序未知|顺序未知|未编号 1 套/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /排序/ }));
  expect(screen.getByText(/暂无可用编号.*按名称/)).toBeVisible();
});

test('收藏初次加载和空态严格互斥', async () => {
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  window.electronAPI = { invoke: jest.fn(() => pending) };
  render(<FavoritesPage />);
  expect(screen.getByText('读取中…')).toBeVisible();
  expect(screen.queryByText(/还没有收藏/)).not.toBeInTheDocument();
  resolve({ folders: [], albums: [], images: [] });
  expect(await screen.findByText(/还没有收藏/)).toBeVisible();
  expect(screen.queryByText('读取中…')).not.toBeInTheDocument();
});

test('收藏读取失败不同时显示空态或加载中', async () => {
  window.electronAPI = { invoke: jest.fn().mockRejectedValue(new Error('读不到收藏')) };
  render(<FavoritesPage />);
  expect(await screen.findByRole('alert')).toHaveTextContent('读取收藏失败');
  expect(screen.queryByText(/还没有收藏|读取中…/)).not.toBeInTheDocument();
});

test('有编号与未编号混排只保留一个分组标签', async () => {
  installCos(null, 1);
  const invoke = window.electronAPI.invoke.getMockImplementation();
  window.electronAPI.invoke.mockImplementation(async (channel, ...args) => {
    const result = await invoke(channel, ...args);
    if (channel !== 'cos-list-sets') return result;
    return { ...result, total: 2, items: [
      { id: 'set:0', displayName: '有编号套图', sourceOrder: 42 },
      ...result.items
    ] };
  });
  render(<CosSetListPage viewKind="cosers" entity={entity} />);
  expect(await screen.findByText('NO.042')).toBeVisible();
  expect(screen.getAllByText('未编号 1 套')).toHaveLength(1);
  expect(screen.queryByText('顺序未知')).not.toBeInTheDocument();
});

test('置顶保存失败与同步异常分开反馈', async () => {
  installCos(reason);
  const invoke = window.electronAPI.invoke.getMockImplementation();
  window.electronAPI.invoke.mockImplementation((channel, ...args) =>
    channel === 'cos-set-person-liked' ? Promise.reject(new Error('fixture write failure')) : invoke(channel, ...args));
  render(<CosSetListPage viewKind="cosers" entity={entity} />);
  await screen.findByRole('button', { name: '顺序资料未更新' });
  fireEvent.click(screen.getByRole('button', { name: '置顶人物' }));
  expect(await screen.findByText('未能置顶人物，请重试。')).toBeVisible();
  expect(screen.getAllByRole('button', { name: '顺序资料未更新' })).toHaveLength(1);
  expect(screen.queryByText('fixture write failure')).not.toBeInTheDocument();
});
