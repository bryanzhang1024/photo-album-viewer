import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import PageHeader from '../../src/ui/shell/PageHeader';
import CosSetListPage from '../../src/ui/features/cos/CosSetListPage';
import FavoritesPage from '../../src/ui/features/favorites/FavoritesPage';

const reason = '人物资料含无效的套图署名匹配';
const personalReason = '人物置顶未能读取，原文件已保留';
const entity = { id: 'person:baiye', name: '白烨' };

function installCos(metadataError, personalError = null) {
  const failure = { metadataError, personalError };
  window.electronAPI = {
    invoke: jest.fn(async (channel, options) => {
      if (channel === 'cos-get-person-state') {
        if (options?.reload) {
          failure.metadataError = null;
          failure.personalError = null;
        }
        return { ...failure };
      }
      if (channel === 'cos-list-sets') return {
        items: [{ id: 'set:1', displayName: '未知套图' }], total: 1
      };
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
  const status = await screen.findByRole('button', { name: '人物资料异常' });
  expect(screen.getAllByRole('button', { name: '人物资料异常' })).toHaveLength(1);
  expect(screen.queryByText(reason)).not.toBeInTheDocument();
  fireEvent.click(status);
  expect(screen.getByText('查看技术详情').parentElement).not.toHaveAttribute('open');
  fireEvent.click(screen.getByText('查看技术详情'));
  expect(screen.getByText(reason)).toBeVisible();
  window.electronAPI.invoke.mockClear();
  fireEvent.click(screen.getByRole('button', { name: '立即重试' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: '人物资料异常' })).not.toBeInTheDocument());
  expect(window.electronAPI.invoke).toHaveBeenCalledWith('cos-get-person-state', { reload: true });
  expect(window.electronAPI.invoke).not.toHaveBeenCalledWith('cos-refresh');
  expect(window.electronAPI.invoke.mock.calls.filter(([channel]) => channel === 'cos-get-person-state')).toHaveLength(1);
});

test('分别提示人物置顶文件故障和外部人物资料故障，重试后不显示黄牌', async () => {
  installCos(reason, personalReason);
  render(<CosSetListPage viewKind="cosers" entity={entity} />);
  const personal = await screen.findByRole('button', { name: '人物置顶文件损坏' });
  expect(screen.getByRole('button', { name: '人物资料异常' })).toBeVisible();
  fireEvent.click(personal);
  fireEvent.click(screen.getByText('查看技术详情'));
  expect(screen.getByText(personalReason)).toBeVisible();
  expect(screen.queryByText(reason)).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: '立即重试' }));

  await waitFor(() => expect(screen.queryByRole('button', { name: '人物置顶文件损坏' })).not.toBeInTheDocument());
  expect(screen.queryByRole('button', { name: '人物资料异常' })).not.toBeInTheDocument();
});

test.each(['all', 'characters'])('%s 列表不显示署名同步错误', async (viewKind) => {
  installCos(reason);
  render(<CosSetListPage viewKind={viewKind} />);
  await screen.findByText('未知套图');
  expect(screen.queryByText(reason)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '人物资料异常' })).not.toBeInTheDocument();
  expect(window.electronAPI.invoke).not.toHaveBeenCalledWith('cos-get-person-state');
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

test('旧来源编号数据不显示卡片编号或分组标签', async () => {
  installCos(null);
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
  expect(await screen.findByText('有编号套图')).toBeVisible();
  expect(screen.getByText('未知套图')).toBeVisible();
  expect(screen.queryByText('NO.042')).not.toBeInTheDocument();
  expect(screen.queryByText('未编号 1 套')).not.toBeInTheDocument();
  expect(screen.queryByText('顺序未知')).not.toBeInTheDocument();
});

test('置顶保存失败与同步异常分开反馈', async () => {
  installCos(reason);
  const invoke = window.electronAPI.invoke.getMockImplementation();
  window.electronAPI.invoke.mockImplementation((channel, ...args) =>
    channel === 'cos-set-person-liked' ? Promise.reject(new Error('fixture write failure')) : invoke(channel, ...args));
  render(<CosSetListPage viewKind="cosers" entity={entity} />);
  await screen.findByRole('button', { name: '人物资料异常' });
  fireEvent.click(screen.getByRole('button', { name: '置顶人物' }));
  expect(await screen.findByText('未能置顶人物，请重试。')).toBeVisible();
  expect(screen.getAllByRole('button', { name: '人物资料异常' })).toHaveLength(1);
  expect(screen.queryByText('fixture write failure')).not.toBeInTheDocument();
});
