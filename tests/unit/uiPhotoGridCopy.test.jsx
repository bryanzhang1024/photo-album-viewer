import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import FolderPage from '../../src/ui/features/folder/FolderPage';
import CosSetAlbumPage from '../../src/ui/features/cos/CosSetAlbumPage';
import App from '../../src/ui/App';

const source = { sourceId: 'src_a', label: '照片', rootPath: '/photos' };
const names = ['1.png', '2.png', '3.png'];
function mock({ folders = [] } = {}) {
  const listeners = new Map();
  window.electronAPI = {
    platform: 'darwin',
    send: jest.fn(),
    on: jest.fn((channel, fn) => { listeners.set(channel, fn); return () => listeners.delete(channel); }),
    invoke: jest.fn(async (channel, ...args) => {
      if (channel === 'load-source-roots-v1') return { ok: true, data: { sources: [source] } };
      if (channel === 'get-directory-level-v1') return { ok: true, data: {
        locator: { sourceId: 'src_a', relativePath: '', absolutePath: '/photos' },
        facts: { childDirectoryCount: folders.length, directMediaCount: 3 },
        children: folders.map(name => ({
          name, status: 'ok', ref: { sourceId: 'src_a', relativePath: name },
          facts: { directMediaCount: 0, childDirectoryCount: 0 }, approximate: { coverSamples: [] }
        })),
        approximate: { coverSamples: [] },
        directMedia: names.map((name, i) => ({ relativePath: name, name, size: 100, mtimeMs: i }))
      } };
      if (channel === 'load-favorites') return { folders: [], albums: [], images: [] };
      if (channel === 'list-directory-files-v1') return { success: true, files: [] };
      if (channel === 'cos-get-set') return { id: 's1', displayName: '套图' };
      if (channel === 'cos-list-set-ids') return { ids: ['s1'] };
      if (channel === 'cos-get-set-images') return { images: names.map(name => ({ name, path: `/photos/${name}`, size: 100 })), totalCount: 3, hasMore: false };
      if (['copy-images-to-clipboard', 'copy-paths-to-clipboard'].includes(channel)) return { success: true, count: args[0].length };
      return { ok: true, data: {} };
    })
  };
  return listeners;
}
beforeEach(() => { window.localStorage.clear(); window.sessionStorage.clear(); });

test.each(['folder', 'cos'])('%s：⌘点选三张不打开查看器，复制顺序正确，普通单击仍可开大图', async kind => {
  mock();
  const page = render(kind === 'folder'
    ? <FolderPage source={source} relativePath="" viewMode="grid" onOpenFolder={jest.fn()} />
    : <CosSetAlbumPage setId="s1" setName="套图" />);
  await screen.findByText('1.png');
  for (const name of ['3.png', '1.png', '2.png']) fireEvent.click(screen.getByText(name).closest('.grid-card'), { metaKey: true });
  expect(page.container.querySelector('[role="dialog"]')).toBeNull();
  expect(page.container.querySelectorAll('.grid-card.selected')).toHaveLength(3);
  act(() => window.dispatchEvent(new CustomEvent('pav:copy-selection', { cancelable: true })));
  await waitFor(() => expect(window.electronAPI.invoke).toHaveBeenCalledWith('copy-images-to-clipboard', ['/photos/1.png', '/photos/2.png', '/photos/3.png']));
  expect(await screen.findByText('已复制 3 张原图')).toBeInTheDocument();
  fireEvent.keyDown(window, { key: 'ArrowDown' });
  expect(page.container.querySelectorAll('.grid-card.selected')).toHaveLength(1);
  await act(async () => fireEvent.click(screen.getByText('2.png').closest('.grid-card')));
  expect(page.container.querySelector('[role="dialog"]')).toBeTruthy();
});

test('原生菜单复制命令在网格有选择时进入批量复制；输入框里仍复制文本', async () => {
  const listeners = mock();
  window.localStorage.setItem('pav.tabs.v1', JSON.stringify({ tabs: [{ history: [{ kind: 'folder', sourceId: 'src_a', relativePath: '' }], historyIndex: 0 }], activeIndex: 0 }));
  render(<App />);
  await screen.findByText('1.png');
  fireEvent.click(screen.getByText('1.png').closest('.grid-card'), { metaKey: true });
  const fallback = jest.fn();
  document.execCommand = fallback;
  act(() => listeners.get('menu-command')({ command: 'copy' }));
  await waitFor(() => expect(window.electronAPI.invoke).toHaveBeenCalledWith('copy-images-to-clipboard', ['/photos/1.png']));
  expect(fallback).not.toHaveBeenCalled();
  const input = document.createElement('input');
  document.body.appendChild(input);
  input.focus();
  act(() => listeners.get('menu-command')({ command: 'copy' }));
  expect(fallback).toHaveBeenCalledWith('copy');
  input.remove();
  delete document.execCommand;
});

test.each(['folder', 'cos'])('%s：方向键高亮的单张照片可直接拖出', async kind => {
  mock();
  const { container } = render(kind === 'folder'
    ? <FolderPage source={source} relativePath="" viewMode="grid" onOpenFolder={jest.fn()} />
    : <CosSetAlbumPage setId="s1" setName="套图" />);
  await screen.findByText('1.png');
  fireEvent.keyDown(window, { key: 'ArrowDown' });
  const highlighted = container.querySelector('.grid-card.selected .grid-card-cover');
  expect(highlighted).toBeInTheDocument();
  expect(highlighted).toHaveAttribute('draggable', 'true');
  fireEvent(highlighted, new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
  fireEvent.dragStart(highlighted);
  expect(window.electronAPI.send).toHaveBeenCalledWith('drag-images', ['/photos/1.png']);
});

test.each(['folder', 'cos'])('%s：右键已选图片复制整组选中路径，未选图片只复制自己', async kind => {
  mock();
  render(kind === 'folder'
    ? <FolderPage source={source} relativePath="" viewMode="grid" onOpenFolder={jest.fn()} />
    : <CosSetAlbumPage setId="s1" setName="套图" />);
  await screen.findByText('1.png');
  const card = name => screen.getByText(name).closest('.grid-card');
  for (const name of ['3.png', '1.png']) fireEvent.click(card(name), { metaKey: true });
  expect(screen.getByText('已选 2 张')).toBeInTheDocument();

  fireEvent.contextMenu(card('3.png'));
  fireEvent.click(await screen.findByRole('menuitem', { name: '复制 2 条路径' }));
  expect(await screen.findByText('已复制 2 条路径')).toBeInTheDocument();
  expect(window.electronAPI.invoke).toHaveBeenLastCalledWith('copy-paths-to-clipboard', ['/photos/1.png', '/photos/3.png']);

  fireEvent.contextMenu(card('2.png'));
  fireEvent.click(await screen.findByRole('menuitem', { name: '复制路径' }));
  expect(await screen.findByText('已复制 1 条路径')).toBeInTheDocument();
  expect(window.electronAPI.invoke).toHaveBeenLastCalledWith('copy-paths-to-clipboard', ['/photos/2.png']);
});

test('文件夹网格支持右键和键盘高亮复制文件夹路径', async () => {
  mock({ folders: ['album'] });
  render(<FolderPage source={source} relativePath="" viewMode="grid" onOpenFolder={jest.fn()} />);
  const folder = await screen.findByText('album');
  fireEvent.contextMenu(folder.closest('.grid-card'));
  fireEvent.click(await screen.findByRole('menuitem', { name: '复制路径' }));
  expect(await screen.findByText('已复制 1 条路径')).toBeInTheDocument();

  fireEvent.keyDown(window, { key: 'ArrowDown' });
  act(() => window.dispatchEvent(new CustomEvent('pav:copy-selection-path', { cancelable: true })));
  expect(await screen.findByText('已复制 1 条路径')).toBeInTheDocument();
  expect(window.electronAPI.invoke.mock.calls.filter(([channel]) => channel === 'copy-paths-to-clipboard'))
    .toEqual(Array(2).fill(['copy-paths-to-clipboard', ['/photos/album']]));
});

test('列表高亮项经原生快捷键复制，打开查看器后同一命令只复制当前图片', async () => {
  const listeners = mock({ folders: ['album'] });
  window.localStorage.setItem('pav.tabs.v1', JSON.stringify({
    tabs: [{ history: [{ kind: 'folder', sourceId: 'src_a', relativePath: '' }], historyIndex: 0 }],
    activeIndex: 0
  }));
  render(<App />);
  await screen.findByText('album');
  act(() => listeners.get('menu-command')({ command: 'view-list' }));
  const copy = async () => {
    fireEvent.keyDown(document.activeElement, { key: 'ç', code: 'KeyC', metaKey: true, altKey: true });
    await act(async () => listeners.get('menu-command')({ command: 'copy-path' }));
  };
  fireEvent.click(screen.getByText('album'));
  await copy();
  expect(await screen.findByText('已复制 1 条路径')).toBeInTheDocument();

  fireEvent.click(screen.getByText('2.png'));
  await copy();
  await act(async () => fireEvent.keyDown(window, { key: 'Enter' }));
  expect(screen.getByRole('dialog', { name: '大图查看器' })).toBeInTheDocument();
  await copy();
  expect(await screen.findByText('已复制路径')).toHaveClass('viewer-toast');
  expect(window.electronAPI.invoke.mock.calls.filter(([channel]) => channel === 'copy-paths-to-clipboard'))
    .toEqual([
      ['copy-paths-to-clipboard', ['/photos/album']],
      ['copy-paths-to-clipboard', ['/photos/2.png']],
      ['copy-paths-to-clipboard', ['/photos/2.png']]
    ]);
});
