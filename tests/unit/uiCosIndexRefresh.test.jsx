import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import CosHomePage from '../../src/ui/features/cos/CosHomePage';
import CosEntityPage from '../../src/ui/features/cos/CosEntityPage';
import CosSetAlbumPage from '../../src/ui/features/cos/CosSetAlbumPage';
import CosSetListPage from '../../src/ui/features/cos/CosSetListPage';
import { CHANNELS } from '../../src/ui/data/ipc';

function installApi(handler) {
  const listeners = new Map();
  window.electronAPI = {
    platform: 'darwin',
    invoke: jest.fn(async (channel, ...args) => handler(channel, ...args)),
    on: (channel, listener) => {
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel).add(listener);
      return () => listeners.get(channel).delete(listener);
    }
  };
  return (channel, payload) => listeners.get(channel)?.forEach(listener => listener(payload));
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
  expect(screen.getByText(/正在查找套图/)).toBeInTheDocument();

  finished = true;
  act(() => emit(CHANNELS.COS_LIBRARY_UPDATED, { type: 'index-ready', refreshing: false }));

  expect(await screen.findByText('刚入库')).toBeInTheDocument();
  expect(screen.getByText('2 套 · 2 张图片')).toBeInTheDocument();
  expect(screen.queryByText(/正在查找套图/)).not.toBeInTheDocument();
});

test('首页从旧缓存启动时提示正在同步，不把暂时空的最近添加当成最终结果', async () => {
  let refreshing = true;
  const emit = installApi(channel => channel === CHANNELS.COS_GET_STATUS
    ? homeStatus(1, { refreshing }) : { items: [] });
  render(<CosHomePage />);
  expect(await screen.findByRole('heading', { name: '最近添加' })).toBeVisible();
  expect(screen.getByText('正在同步新套图…')).toBeVisible();
  expect(screen.queryByText('暂无添加记录')).not.toBeInTheDocument();

  refreshing = false;
  act(() => emit(CHANNELS.COS_LIBRARY_UPDATED, { type: 'index-ready', refreshing }));
  expect(await screen.findByText('暂无添加记录')).toBeVisible();
  expect(screen.queryByText('正在同步新套图…')).not.toBeInTheDocument();
});

test('the Cos home shows a configured root read failure and can retry it', async () => {
  let failed = true;
  const emit = installApi(channel => {
    if (channel === CHANNELS.COS_GET_STATUS) return failed
      ? homeStatus(0, { state: 'partial', errors: [{ rootId: root.id, relativePath: '', code: 'EACCES', message: '权限被拒绝' }] })
      : homeStatus(1);
    if (channel === CHANNELS.COS_REFRESH) {
      failed = false;
      emit(CHANNELS.COS_LIBRARY_UPDATED, { type: 'index-ready', refreshing: false });
    }
    return { items: [] };
  });
  render(<CosHomePage />);
  expect(await screen.findByText('暂时无法读取图库位置')).toBeInTheDocument();
  expect(screen.queryByText(/权限被拒绝/)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '添加图库文件夹' })).not.toBeInTheDocument();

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
  const emit = installApi(channel => {
    if (channel === CHANNELS.COS_REFRESH) {
      rebuilt = true;
      emit(CHANNELS.COS_LIBRARY_UPDATED, { type: 'index-ready', refreshing: false });
    }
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

test.each(['intakeAt', 'mediaDate', 'imageCount', 'displayName', 'lastModified', null])('%s 排序的套内换套队列跟随整库与单套更新', async (sortBy) => {
  const options = sortBy && { coserId: 'person:a', sortBy, sortDirection: 'desc' };
  let ids = ['current', 'older'];
  const emit = installApi((channel, ...args) => {
    if (channel === CHANNELS.COS_LIST_SET_IDS) return ids;
    if (channel === CHANNELS.COS_GET_SET) return { id: args[0], displayName: args[0] };
    if (channel === CHANNELS.COS_GET_SET_IMAGES) {
      return { images: [{ path: '/cos/01.jpg', name: '01.jpg' }], totalCount: 1, hasMore: false };
    }
    return {};
  });
  const onNavigateSet = jest.fn();
  render(<CosSetAlbumPage setId="current" setName="current" options={options} onNavigateSet={onNavigateSet} />);
  await screen.findByText('01.jpg');
  const previous = screen.getByRole('button', { name: '上一套' });
  expect(previous).toBeDisabled();

  ids = ['newer', 'current', 'older'];
  await act(async () => emit(CHANNELS.COS_LIBRARY_UPDATED, { type: 'index-ready' }));

  expect(previous).toBeEnabled();
  ids = ['latest', 'current'];
  await act(async () => emit(CHANNELS.COS_SET_UPDATED, { setId: 'some-other-set' }));
  expect(screen.getByRole('button', { name: '下一套' })).toBeDisabled();
  expect(window.electronAPI.invoke.mock.calls.filter(([channel]) => channel === CHANNELS.COS_LIST_SET_IDS))
    .toEqual(Array.from({ length: 3 }, () => [CHANNELS.COS_LIST_SET_IDS, options || {}]));
  await act(async () => fireEvent.click(previous));
  expect(onNavigateSet).toHaveBeenCalledWith(expect.objectContaining({ setId: 'latest', options }));
});

test('最近添加保留离线卡片，但换套与随机使用独立的在线队列', async () => {
  const items = [{ id: 'shown', displayName: '离线仍然展示' }, { id: 'current', displayName: '当前套图' }];
  const recent = { sortBy: 'firstIntakeAt', sortDirection: 'desc', viewKind: 'recent' };
  installApi((channel, id) => {
    if (channel === CHANNELS.COS_GET_STATUS) return homeStatus(2);
    if (channel === CHANNELS.COS_LIST_SETS) return { items };
    if (channel === CHANNELS.COS_LIST_SET_IDS) return ['current', 'next'];
    if (channel === CHANNELS.COS_LIST_RANDOM_SET_IDS) return ['current', 'random'];
    if (channel === CHANNELS.COS_GET_SET) return { id, displayName: id };
    if (channel === CHANNELS.COS_GET_SET_IMAGES) {
      return { images: [{ path: '/cos/01.jpg', name: '01.jpg' }], totalCount: 1, hasMore: false };
    }
    return {};
  });
  const navigate = jest.fn();
  const home = render(<CosHomePage onNavigate={navigate} />);
  expect(await screen.findByText('离线仍然展示')).toBeVisible();
  fireEvent.click(screen.getByText('当前套图'));
  expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ origin: { viewKind: 'recent' } }));
  const [location] = navigate.mock.calls[0];
  home.unmount();

  const navigateSet = jest.fn();
  render(<CosSetAlbumPage {...location} onNavigateSet={navigateSet} />);
  await screen.findByText('01.jpg');
  expect(screen.getByRole('button', { name: '上一套' })).toBeDisabled();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '下一套' })));
  expect(navigateSet).toHaveBeenLastCalledWith(expect.objectContaining({ setId: 'next' }));
  expect(window.electronAPI.invoke).toHaveBeenCalledWith(CHANNELS.COS_LIST_SET_IDS, recent);
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '随机一套' })));
  expect(navigateSet).toHaveBeenLastCalledWith(expect.objectContaining({ setId: 'random' }));
  expect(window.electronAPI.invoke).toHaveBeenCalledWith(CHANNELS.COS_LIST_RANDOM_SET_IDS, recent);
});

test('图库仍可浏览时，只从单一状态入口查看离线位置和故障详情', async () => {
  installApi((channel, options) => {
    if (channel === CHANNELS.COS_GET_STATUS) return homeStatus(1, {
      roots: [{ ...root, ...(options?.includeRootPaths ? { path: '/fixture/cos' } : {}), status: 'offline' }],
      refreshError: 'fixture refresh error',
      intakeError: 'fixture intake error'
    });
    return { items: [] };
  });
  render(<CosHomePage />);
  const status = await screen.findByRole('button', { name: /1 个位置未连接/ });
  expect(screen.queryByText(/fixture .* error/)).not.toBeInTheDocument();
  fireEvent.click(status);
  expect(screen.getByRole('dialog', { name: '管理图库位置' })).toBeVisible();
  expect(await screen.findByText('/fixture/cos')).toBeVisible();
  expect(screen.getByRole('button', { name: '重试连接' })).toBeEnabled();
});

test('零来源时只有一个添加入口', async () => {
  installApi(channel => channel === CHANNELS.COS_GET_STATUS
    ? homeStatus(0, { state: 'empty', roots: [] }) : { items: [] });
  render(<CosHomePage />);
  expect(await screen.findAllByRole('button', { name: '添加图库文件夹' })).toHaveLength(1);
  expect(screen.queryByRole('button', { name: '管理图库位置' })).not.toBeInTheDocument();
});

test('a damaged roots config reports the problem rather than inviting the user to start an empty library', async () => {
  const configError = '无法读取 Cos 图库位置配置，原文件已保留。';
  installApi(channel => channel === CHANNELS.COS_GET_STATUS
    ? homeStatus(0, { state: 'error', configError, roots: [] }) : { items: [] });

  render(<CosHomePage />);
  expect(await screen.findByRole('alert')).toHaveTextContent(configError);
  expect(screen.queryByRole('button', { name: '添加图库文件夹' })).not.toBeInTheDocument();
});

test('最近添加保留收藏操作，并仅给刚入库的套图显示「新」角标', async () => {
  const recentSet = {
    id: 'recent', displayName: '新近套图', firstIntakeAt: Date.now(),
    favoriteTargets: [{ path: '/fixture/cos/recent' }]
  };
  const oldSet = { id: 'old', displayName: '旧套图', firstIntakeAt: Date.now() - 30 * 24 * 60 * 60 * 1000 };
  let favorites = { folders: [], albums: [], images: [] };
  installApi((channel, payload) => {
    if (channel === CHANNELS.COS_GET_STATUS) return homeStatus(2);
    if (channel === CHANNELS.COS_LIST_SETS) return { items: [recentSet, oldSet] };
    if (channel === CHANNELS.LOAD_FAVORITES) return favorites;
    if (channel === CHANNELS.SAVE_FAVORITES) { favorites = payload; return { success: true }; }
    return { items: [] };
  });
  const navigate = jest.fn();
  const { container } = render(<CosHomePage onNavigate={navigate} />);
  await screen.findByText('新近套图');
  expect(container.querySelector('[data-key="recent"] .card-badge')).toHaveTextContent('新');
  expect(container.querySelector('[data-key="old"] .card-badge')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '收藏' }));
  expect(await screen.findByRole('button', { name: '取消收藏' })).toBeVisible();
  expect(favorites.albums).toEqual([expect.objectContaining({ path: '/fixture/cos/recent', cosSetId: 'recent' })]);
  expect(navigate).not.toHaveBeenCalled();
});

test('one manual refresh reloads exactly once in both the initiating and observing home', async () => {
  let emit;
  let finished = false;
  const ipcMain = { handle: jest.fn() };
  const { CosLibraryService } = require('../../src/main/services/CosLibraryService');
  const { registerCosLibraryIpcHandlers } = require('../../src/main/services/CosLibraryIpc');
  const service = new CosLibraryService({ configPath: '/unused/config', cachePath: '/unused/cache' });
  service.initialized = true;
  service.getStatus = () => homeStatus(finished ? 2 : 1, { refreshing: Boolean(service.refreshing) });
  const progress = { processed: 1, total: 2 };
  service.refreshOnce = async (options) => {
    await Promise.resolve();
    options?.onProgress?.(progress);
    service.publish('progress', progress);
    finished = true;
    return homeStatus(2);
  };
  const received = [jest.fn(), jest.fn()];
  const sender = { send: received[0] };
  registerCosLibraryIpcHandlers({
    ipcMain, service,
    broadcast(channel, payload) {
      for (const receive of received) receive(channel, payload);
      emit(channel, payload);
    }
  });
  const refresh = ipcMain.handle.mock.calls.find(([channel]) => channel === CHANNELS.COS_REFRESH)[1];
  emit = installApi(channel => {
    if (channel === CHANNELS.COS_GET_STATUS) return service.getStatus();
    if (channel === CHANNELS.COS_REFRESH) return refresh({ sender });
    return { items: [] };
  });
  render(<><CosHomePage /><CosHomePage /></>);
  const buttons = await screen.findAllByRole('button', { name: '刷新图库' });
  window.electronAPI.invoke.mockClear();

  await act(async () => fireEvent.click(buttons[0]));
  for (const receive of received) {
    expect(receive.mock.calls.filter(([channel]) => channel === CHANNELS.COS_INDEX_PROGRESS))
      .toEqual([[CHANNELS.COS_INDEX_PROGRESS, progress]]);
    expect(receive.mock.calls.filter(([channel, payload]) => channel === CHANNELS.COS_LIBRARY_UPDATED && !payload.refreshing))
      .toHaveLength(1);
  }
  expect(screen.getAllByText('2 套 · 2 张图片')).toHaveLength(2);
  expect(window.electronAPI.invoke.mock.calls.filter(([channel]) => channel === CHANNELS.COS_GET_STATUS)).toHaveLength(2);
  expect(window.electronAPI.invoke.mock.calls.filter(([channel]) => channel === CHANNELS.COS_LIST_SETS)).toHaveLength(2);
});

test('removing a Cos root waits for native confirmation and respects cancellation', async () => {
  let resolveConfirmation;
  const emit = installApi(channel => {
    if (channel === CHANNELS.COS_GET_STATUS) return homeStatus(1);
    if (channel === CHANNELS.CONFIRM_DIALOG) return new Promise(resolve => { resolveConfirmation = resolve; });
    if (channel === CHANNELS.COS_REMOVE_ROOT) {
      const status = homeStatus(0, { roots: [], refreshing: false });
      emit(CHANNELS.COS_LIBRARY_UPDATED, { ...status, type: 'index-ready' });
      return status;
    }
    return { items: [] };
  });
  render(<CosHomePage />);
  fireEvent.click(await screen.findByRole('button', { name: '管理图库位置' }));
  const remove = screen.getByRole('button', { name: '移除 图库' });
  const invoke = window.electronAPI.invoke;
  fireEvent.click(remove);
  expect(invoke).not.toHaveBeenCalledWith(CHANNELS.COS_REMOVE_ROOT, root.id);
  await act(async () => resolveConfirmation(false));
  expect(invoke).not.toHaveBeenCalledWith(CHANNELS.COS_REMOVE_ROOT, root.id);
  fireEvent.click(remove);
  await act(async () => resolveConfirmation(true));
  expect(invoke).toHaveBeenCalledWith(CHANNELS.COS_REMOVE_ROOT, root.id);
});

test('set content broadcasts reload only the open set, preserving the bound physical copy', async () => {
  const { default: CosSetAlbumPage } = require('../../src/ui/features/cos/CosSetAlbumPage');
  let name = '先前照片.jpg';
  const requests = [];
  const emit = installApi((channel, setId, options) => {
    if (channel !== CHANNELS.COS_GET_SET_IMAGES) return null;
    requests.push([setId, options]);
    return { locationId: 'copy-a', images: [{ path: `/album/${name}`, name }], totalCount: 1 };
  });
  render(<CosSetAlbumPage setId="stable" />);
  expect(await screen.findByText(name)).toBeVisible();
  act(() => emit(CHANNELS.COS_SET_UPDATED, { setId: 'another-set', locationId: 'copy-b' }));
  expect(requests).toHaveLength(1);
  name = '新照片.jpg';
  act(() => emit(CHANNELS.COS_SET_UPDATED, { setId: 'stable', locationId: 'copy-a' }));
  expect(await screen.findByText(name)).toBeVisible();
  expect(requests[1]).toEqual(['stable', expect.objectContaining({ locationId: 'copy-a' })]);
  expect(requests[1][1]).not.toHaveProperty('forceRefresh');
});

test('person preference broadcasts update another Cos window without pretending to be an index refresh', async () => {
  let liked = false;
  const emit = installApi(channel => {
    if (channel === CHANNELS.COS_GET_PERSON_STATE) return { likedIds: [] };
    if (channel === CHANNELS.COS_LIST_COSERS) return {
      items: [{ id: 'person:a', name: 'A', setCount: 1, liked }], total: 1
    };
    return null;
  });
  render(<CosEntityPage kind="cosers" />);
  expect(await screen.findByRole('button', { name: '置顶人物' })).toBeVisible();
  liked = true;
  act(() => emit(CHANNELS.COS_PERSON_STATE_UPDATED, { likedIds: ['person:a'] }));
  expect(await screen.findByRole('button', { name: '已置顶' })).toBeVisible();
});
