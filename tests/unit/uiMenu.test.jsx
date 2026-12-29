import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import App from '../../src/ui/App';
import { openSidebarLibrary, useWideSidebar } from '../helpers/sidebarLibrary';

useWideSidebar();
import Menu from '../../src/ui/components/Menu';

const SOURCE = { sourceId: 'src_11111111-1111-4111-8111-111111111111', label: 'A-库', rootPath: '/A' };
const SNAPSHOT = {
  locator: { sourceId: SOURCE.sourceId, relativePath: '', absolutePath: '/A' },
  facts: { childDirectoryCount: 1, directMediaCount: 0 },
  children: [{
    name: '套图',
    ref: { sourceId: SOURCE.sourceId, relativePath: '套图' },
    status: 'ok',
    facts: { directMediaCount: 0, childDirectoryCount: 0 },
    mtimeMs: 1,
    approximate: { coverSamples: [] }
  }],
  directMedia: [],
  approximate: { coverSamples: [] }
};

let menuHandler = null;
let calls = [];

function installMock() {
  calls = [];
  window.electronAPI = {
    platform: 'darwin',
    invoke: jest.fn(async (channel) => {
      calls.push(channel);
      if (channel === 'load-source-roots-v1') return { ok: true, data: { sources: [SOURCE] } };
      if (channel === 'get-directory-level-v1') return { ok: true, data: SNAPSHOT };
      if (channel === 'list-directory-files-v1') return { success: true, files: [] };
      if (channel === 'load-favorites') return { folders: [], albums: [], images: [] };
      return { ok: true, data: {} };
    }),
    on: jest.fn((channel, handler) => {
      if (channel === 'menu-command') menuHandler = handler;
      return () => { if (menuHandler === handler) menuHandler = null; };
    })
  };
  if (!window.ResizeObserver) {
    window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  }
}

const send = (command) => menuHandler?.({ command });

describe('菜单命令 → 渲染层行为', () => {
  beforeEach(() => {
    window.localStorage.clear();
    menuHandler = null;
    installMock();
  });

  test('新建标签页 / 关闭标签页', async () => {
    render(<App />);
    await screen.findByRole('tablist');
    expect(screen.getAllByRole('tab')).toHaveLength(1);

    send('new-tab');
    await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(2));

    send('close-tab');
    await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(1));
  });

  test('目录页通过统一开窗通道发送当前目录目标', async () => {
    render(<App />);
    openSidebarLibrary();
    const sidebar = within(screen.getByLabelText('侧栏'));
    await userEvent.click((await sidebar.findByText('A-库')).closest('button'));

    await act(async () => send('new-window'));

    expect(window.electronAPI.invoke).toHaveBeenCalledWith('create-new-instance', {
      contractVersion: 1,
      target: {
        sourceId: SOURCE.sourceId,
        relativePath: '',
        viewMode: 'browse',
        initialMediaRelativePath: null
      }
    });
  });

  test('收藏页通过统一开窗通道请求空白窗口', async () => {
    render(<App />);
    openSidebarLibrary();
    await userEvent.click(within(screen.getByLabelText('侧栏')).getByRole('button', { name: '我的收藏' }));
    expect(screen.getByRole('tab', { name: '我的收藏' })).toBeInTheDocument();

    act(() => send('new-window'));

    expect(window.electronAPI.invoke).toHaveBeenCalledWith('create-new-instance');
  });

  test('单标签 ⌘W 关闭窗口，⇧⌘W 始终关闭窗口', async () => {
    const closeSpy = jest.spyOn(window, 'close').mockImplementation(() => {});
    try {
      render(<App />);
      await screen.findByRole('tablist');
      act(() => send('close-tab'));
      act(() => send('close-window'));
      expect(closeSpy).toHaveBeenCalledTimes(2);
    } finally {
      closeSpy.mockRestore();
    }
  });

  test('收藏页与窗口工具栏按钮共享 ⌘1、⌘2 视图状态', async () => {
    const invoke = window.electronAPI.invoke.getMockImplementation();
    window.electronAPI.invoke.mockImplementation((channel) => (
      channel === 'load-favorites'
        ? Promise.resolve({ folders: [{ id: 'f1', path: '/A', name: '收藏的目录' }] })
        : invoke(channel)
    ));
    const { container } = render(<App />);
    openSidebarLibrary();
    await userEvent.click(within(screen.getByLabelText('侧栏')).getByRole('button', { name: '我的收藏' }));
    await screen.findByText('收藏的目录');
    const toolbar = within(screen.getByRole('banner', { name: '窗口工具栏' }));
    const grid = toolbar.getByRole('button', { name: '图标视图' });
    const list = toolbar.getByRole('button', { name: '列表视图' });
    expect(screen.getAllByRole('button', { name: '列表视图' })).toHaveLength(1);
    expect(grid).toHaveAttribute('aria-pressed', 'true');

    act(() => send('view-list'));
    expect(list).toHaveAttribute('aria-pressed', 'true');
    expect(grid).toHaveAttribute('aria-pressed', 'false');
    expect(container.querySelector('.fav-row')).toHaveTextContent('收藏的目录');

    act(() => send('view-grid'));
    expect(container.querySelector('.grid-card')).toHaveTextContent('收藏的目录');
    expect(grid).toHaveAttribute('aria-pressed', 'true');

    await userEvent.click(list);
    expect(list).toHaveAttribute('aria-pressed', 'true');
    act(() => send('view-grid'));
    expect(grid).toHaveAttribute('aria-pressed', 'true');
    expect(list).toHaveAttribute('aria-pressed', 'false');
  });

  test('⌘1 网格 / ⌘2 列表 切换当前文件夹视图', async () => {
    const { container } = render(<App />);
    openSidebarLibrary();
    const sidebar = within(screen.getByLabelText('侧栏'));
    await sidebar.findByText('A-库');
    await userEvent.click(sidebar.getByText('A-库').closest('button'));
    await waitFor(() => expect(container.querySelector('.grid-card')).toBeTruthy());

    send('view-list');
    await waitFor(() => expect(container.querySelector('.folder-list-head')).toBeTruthy());

    send('view-grid');
    await waitFor(() => expect(container.querySelector('.grid-card')).toBeTruthy());
  });

  test('聚焦搜索与打开设置', async () => {
    render(<App />);
    openSidebarLibrary();
    const sidebar = within(screen.getByLabelText('侧栏'));
    await sidebar.findByText('A-库');
    await userEvent.click(sidebar.getByText('A-库').closest('button'));

    send('focus-search');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('searchbox')));

    send('open-settings');
    await waitFor(() => expect(calls).toContain('open-settings-window'));
  });

  test('刷新命令会让当前文件夹重新扫描', async () => {
    render(<App />);
    openSidebarLibrary();
    const sidebar = within(screen.getByLabelText('侧栏'));
    await sidebar.findByText('A-库');
    await userEvent.click(sidebar.getByText('A-库').closest('button'));
    await waitFor(() => expect(calls.filter((c) => c === 'get-directory-level-v1').length).toBeGreaterThan(0));
    const before = calls.filter((c) => c === 'get-directory-level-v1').length;

    send('refresh');
    await waitFor(() => expect(calls.filter((c) => c === 'get-directory-level-v1').length).toBeGreaterThan(before));
  });

  test('查看器打开时，标签/视图类菜单命令不作用到背后窗口', async () => {
    render(<App />);
    await screen.findByRole('tablist');
    expect(screen.getAllByRole('tab')).toHaveLength(1);

    const invoke = window.electronAPI.invoke;
    const original = invoke.getMockImplementation();
    invoke.mockImplementation((channel, ...args) => channel === 'get-directory-level-v1'
      ? Promise.resolve({ ok: true, data: { ...SNAPSHOT, directMedia: [{ name: 'view.jpg', relativePath: 'view.jpg' }] } })
      : original(channel, ...args));
    await userEvent.click((await screen.findByText('A-库')).closest('button'));
    fireEvent.click((await screen.findByText('view.jpg')).closest('.grid-card'));
    await screen.findByRole('dialog', { name: '大图查看器' });
    act(() => send('new-tab'));
    expect(screen.getAllByRole('tab')).toHaveLength(1);
    act(() => send('view-grid'));
    expect(screen.getByRole('dialog', { name: '大图查看器' })).toBeVisible();
    act(() => send('close-tab'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getAllByRole('tab')).toHaveLength(1);
  });
});


test('右键菜单只在启用项之间移动，隔离按键并还原焦点', async () => {
  const first = jest.fn();
  const last = jest.fn();
  const behind = jest.fn();
  function Fixture() {
    const [open, setOpen] = React.useState(false);
    return <>
      <button onClick={() => setOpen(true)}>打开菜单</button>
      <Menu open={open} onClose={() => setOpen(false)} items={[
        { key: 'first', label: '第一项', onSelect: first },
        { key: 'disabled', label: '禁用项', disabled: true },
        { key: 'last', label: '末项', onSelect: last }
      ]} />
    </>;
  }
  window.addEventListener('keydown', behind);
  try {
    render(<Fixture />);
    const trigger = screen.getByRole('button', { name: '打开菜单' });
    await userEvent.click(trigger);
    expect(screen.getByRole('menuitem', { name: '第一项' })).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}q');
    expect(screen.getByRole('menuitem', { name: '末项' })).toHaveFocus();
    await userEvent.keyboard('{Home}{End}{Enter}');
    expect(last).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    expect(behind).not.toHaveBeenCalled();
    expect(trigger).toHaveFocus();
    await userEvent.click(trigger);
    await userEvent.keyboard('{Escape}');
    expect(trigger).toHaveFocus();
  } finally {
    window.removeEventListener('keydown', behind);
  }
});


test('实时发布当前页、选择与非查看器模态框的菜单状态', async () => {
  window.localStorage.clear();
  installMock();
  render(<App />);
  openSidebarLibrary();
  const snapshot = () => window.electronAPI.invoke.mock.calls.filter(([channel]) => channel === 'update-app-menu').at(-1)?.[1];
  expect(snapshot()).toMatchObject({ kind: 'roots', up: false, back: false, copyPath: false });
  await userEvent.click((await screen.findByText('A-库')).closest('button'));
  const grid = await screen.findByLabelText('文件网格');
  fireEvent.keyDown(grid, { key: 'Home' });
  await waitFor(() => expect(snapshot()).toMatchObject({
    kind: 'folder', up: true, back: true, viewMode: 'grid', search: true, copyPath: true
  }));

  const invoke = window.electronAPI.invoke;
  const original = invoke.getMockImplementation();
  invoke.mockImplementation((channel, ...args) => {
    if (channel === 'load-favorites') return Promise.resolve({ folders: [{ id: 'f1', path: '/A/lost', name: '失效收藏' }] });
    if (channel === 'inspect-favorites') return Promise.resolve({ items: [{ collection: 'folders', id: 'f1', status: 'missing' }] });
    if (channel === 'plan-favorite-repair') return Promise.resolve({ planId: 'repair', items: [] });
    return original(channel, ...args);
  });
  await userEvent.click(within(screen.getByLabelText('侧栏')).getByRole('button', { name: '我的收藏' }));
  await userEvent.click(await screen.findByRole('button', { name: '修复 1 项失效' }));
  const modal = screen.getByRole('dialog', { name: '定位与修复收藏' });
  await waitFor(() => expect(snapshot()).toMatchObject({ viewer: false, overlay: true, layer: 'dialog' }));
  fireEvent.keyDown(modal, { key: ',', metaKey: true });
  expect(invoke).toHaveBeenCalledWith('open-settings-window');
  await userEvent.click(within(modal).getByRole('button', { name: '关闭' }));
  await waitFor(() => expect(snapshot()).toMatchObject({ viewer: false, overlay: false }));
});

test('普通文件夹响应 paste / move-paste 菜单命令，搜索框聚焦时 paste 走原生文本粘贴', async () => {
  window.localStorage.clear();
  installMock();
  const baseInvoke = window.electronAPI.invoke.getMockImplementation();
  window.electronAPI.invoke.mockImplementation(async (channel, ...args) => {
    if (channel === 'move-images') {
      const req = args[0];
      if (req.action === 'paste') {
        return { mode: 'copy', operation: null, moved: [{ fromName: 'a.jpg', toName: 'a.jpg' }], skipped: [], favoritesPending: 0 };
      }
      if (req.action === 'move-paste') {
        return { mode: 'move', operation: 'op-1', moved: [{ fromName: 'b.jpg', toName: 'b.jpg' }], skipped: [], favoritesPending: 0 };
      }
    }
    return baseInvoke(channel, ...args);
  });

  render(<App />);
  openSidebarLibrary();
  const sidebar = within(screen.getByLabelText('侧栏'));
  await userEvent.click((await sidebar.findByText('A-库')).closest('button'));
  await screen.findByLabelText('文件网格');

  await act(async () => send('paste'));
  expect(window.electronAPI.invoke).toHaveBeenCalledWith('move-images', {
    action: 'paste',
    directory: { sourceId: SOURCE.sourceId, relativePath: '' }
  });
  expect(await screen.findByText(/已粘贴 1 张/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '撤销' })).not.toBeInTheDocument();

  await act(async () => send('move-paste'));
  expect(window.electronAPI.invoke).toHaveBeenCalledWith('move-images', {
    action: 'move-paste',
    directory: { sourceId: SOURCE.sourceId, relativePath: '' }
  });
  expect(await screen.findByText(/已移动 1 张/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '撤销' })).toBeInTheDocument();

  const search = screen.getByPlaceholderText('搜索这个文件夹');
  search.focus();
  await act(async () => send('paste'));
  expect(window.electronAPI.invoke).toHaveBeenCalledWith('paste-text');
});
