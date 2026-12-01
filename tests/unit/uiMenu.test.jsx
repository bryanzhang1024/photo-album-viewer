import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import App from '../../src/ui/App';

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
    await userEvent.click(within(screen.getByLabelText('侧栏')).getByRole('button', { name: '我的收藏' }));
    expect(screen.getByRole('tab', { name: '我的收藏' })).toBeInTheDocument();

    act(() => send('new-window'));

    expect(window.electronAPI.invoke).toHaveBeenCalledWith('create-new-instance');
  });

  test('单标签 ⌘W 回到文件夹首页，⇧⌘W 仍关闭窗口', async () => {
    const closeSpy = jest.spyOn(window, 'close').mockImplementation(() => {});
    try {
      render(<App />);
      const sidebar = screen.getByLabelText('侧栏');
      await userEvent.click(within(sidebar).getByRole('button', { name: '我的收藏' }));
      expect(screen.getByRole('tab', { name: '我的收藏' })).toBeInTheDocument();

      act(() => send('close-tab'));
      expect(closeSpy).not.toHaveBeenCalled();
      expect(screen.getAllByRole('tab')).toHaveLength(1);
      expect(screen.getByRole('tab', { name: '文件夹' })).toBeInTheDocument();

      act(() => send('close-window'));
      expect(closeSpy).toHaveBeenCalledTimes(1);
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

    const fakeViewer = document.createElement('div');
    fakeViewer.setAttribute('role', 'dialog');
    document.body.appendChild(fakeViewer);
    try {
      send('new-tab');
      send('close-tab');
      send('view-grid');
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(screen.getAllByRole('tab')).toHaveLength(1);
    } finally {
      fakeViewer.remove();
    }
  });
});
