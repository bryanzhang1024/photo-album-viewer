import { mockOrientationProbes } from '../helpers/viewerOrientationMock';
import { mockConfirmDialog } from '../helpers/confirmDialogMock';
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import FolderPage from '../../src/ui/features/folder/FolderPage';
import CosSetAlbumPage from '../../src/ui/features/cos/CosSetAlbumPage';
import ImageViewer from '../../src/ui/components/ImageViewer';
import FavoritesPage from '../../src/ui/features/favorites/FavoritesPage';

const source = { sourceId: 'phase3', label: '照片', rootPath: '/photos' };
const images = ['一.jpg', '二.jpg', '三.jpg', '四.jpg'].map((name, index) => ({
  name, path: '/photos/' + name, relativePath: name, size: 100, mtimeMs: index
}));

function install() {
  let favorites = { folders: [], albums: [], images: [] };
  window.electronAPI = {
    platform: 'darwin',
    getLocalImageUrl: path => 'local-image://' + encodeURIComponent(path),
    send: jest.fn(),
    invoke: jest.fn(async (channel, ...args) => {
      if (channel === 'get-directory-level-v1') return { ok: true, data: {
        children: [], directMedia: images, facts: { directMediaCount: 4, childDirectoryCount: 0 }
      } };
      if (channel === 'list-directory-files-v1') return { success: true, files: [] };
      if (channel === 'load-favorites') return favorites;
      if (channel === 'save-favorites') { favorites = args[0]; return { success: true }; }
      if (channel === 'cos-get-set') return { id: 's1', displayName: '套图' };
      if (channel === 'cos-list-set-ids') return { ids: ['s1'] };
      if (channel === 'cos-get-set-images') return { images, totalCount: 4, hasMore: false };
      return { ok: true, success: true, count: args[0]?.length };
    })
  };
  return window.electronAPI;
}

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
const page = viewMode => <FolderPage source={source} relativePath="" viewMode={viewMode} onOpenFolder={jest.fn()} />;
const copy = (path = false) => act(() => {
  window.dispatchEvent(new CustomEvent(path ? 'pav:copy-selection-path' : 'pav:copy-selection', { cancelable: true }));
});
const key = (key, options) => fireEvent.keyDown(window, { key, ...options });

test('照片选区跨列表与网格保留，列表加选后复制四张', async () => {
  const api = install();
  const { rerender, container } = render(page('grid'));
  await screen.findByText(images[0].name);
  const visible = [...container.querySelectorAll('.grid-card')];
  for (const card of visible.slice(0, 3)) fireEvent.click(card, { metaKey: true });
  await act(async () => rerender(page('list')));
  expect(container.querySelectorAll('.folder-row.selected')).toHaveLength(3);
  const remaining = container.querySelector('.folder-row:not(.selected)');
  fireEvent.click(remaining, { metaKey: true });
  await act(async () => copy());
  await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('copy-images-to-clipboard', expect.arrayContaining(images.map(image => image.path))));
  await act(async () => rerender(page('grid')));
  expect(container.querySelectorAll('.grid-card.selected')).toHaveLength(4);
});

test('列表行菜单、收藏按钮、直接拖出都作用于该行', async () => {
  const api = install();
  render(page('list'));
  const row = (await screen.findByText(images[0].name)).closest('.folder-row');
  fireEvent.contextMenu(row);
  fireEvent.click(screen.getByRole('menuitem', { name: '复制原图' }));
  await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('copy-images-to-clipboard', [images[0].path]));
  fireEvent.click(row.querySelector('[aria-label="收藏"]'));
  await waitFor(() => expect(row.querySelector('[aria-label="取消收藏"]')).toBeTruthy());
  fireEvent.dragStart(row);
  expect(api.send).toHaveBeenCalledWith('drag-images', [images[0].path]);
});

test('重试成功后重新挂回目录监听', async () => {
  const api = install();
  const originalInvoke = api.invoke.getMockImplementation();
  let disconnected = false;
  let onChanged;
  api.on = (channel, handler) => {
    if (channel === 'directory-changed-v1') onChanged = handler;
  };
  api.invoke.mockImplementation((channel, ...args) => disconnected && channel === 'get-directory-level-v1'
    ? Promise.resolve({ ok: false, error: { message: '位置未连接' } }) : originalInvoke(channel, ...args));
  render(page('list'));
  await screen.findByText(images[0].name);
  disconnected = true;
  const [, watch] = api.invoke.mock.calls.find(([channel, request]) => channel === 'watch-directory-v1' && request.ref);
  const changed = { ...watch.ref, paneId: watch.paneId, generation: watch.generation };
  act(() => onChanged(changed));
  const retry = await screen.findByRole('button', { name: '重试' });
  const watchCount = () => api.invoke.mock.calls.filter(([channel, request]) => channel === 'watch-directory-v1' && request.ref).length;
  const before = watchCount();
  expect(before).toBeGreaterThan(0);
  disconnected = false;
  fireEvent.click(retry);
  await screen.findByText(images[0].name);
  await waitFor(() => expect(watchCount()).toBeGreaterThan(before));
  const reads = () => api.invoke.mock.calls.filter(([channel]) => channel === 'get-directory-level-v1').length;
  const previousReads = reads();
  await act(async () => onChanged(changed));
  expect(reads()).toBe(previousReads + 1);
});

test('Cos 方向键单选可复制原图及路径', async () => {
  const api = install();
  render(<CosSetAlbumPage setId="s1" setName="套图" />);
  await screen.findByText(images[0].name);
  key('ArrowDown');
  await act(async () => { copy(); copy(true); });
  expect(api.invoke).toHaveBeenCalledWith('copy-images-to-clipboard', [expect.stringMatching(/^\/photos\//)]);
  expect(api.invoke).toHaveBeenCalledWith('copy-paths-to-clipboard', [expect.stringMatching(/^\/photos\//)]);
});

function loadImage(img, width, height) {
  Object.defineProperties(img, { naturalWidth: { value: width }, naturalHeight: { value: height } });
  fireEvent.load(img);
}

test('查看器实际像素缩放和拖拽受旋转后边界约束', async () => {
  install();
  jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    { x: 0, y: 0, left: 0, top: 0, width: 600, height: 400, right: 600, bottom: 400 }
  );
  try {
    const { container } = render(<ImageViewer images={images} />);
    const img = screen.getByAltText(images[0].name);
    loadImage(img, 1000, 800);
    key('1', { metaKey: true });
    expect(container.querySelector('.viewer-zoom')).toHaveTextContent('100%');
    expect(img.style.width).toBe('1000px');
    fireEvent.mouseDown(img, { button: 0, clientX: 300, clientY: 200 });
    fireEvent.mouseMove(img, { clientX: 1000, clientY: 1000 });
    fireEvent.mouseUp(img, { button: 0, clientX: 1000, clientY: 1000 });
    expect(img.style.transform).toContain('translate(200px, 200px)');
    key('0', { metaKey: true });
    expect(container.querySelector('.viewer-zoom')).toHaveTextContent('适应');
    expect(img.style.transform).toContain('translate(0px, 0px)');
    await act(async () => {});
  } finally { jest.restoreAllMocks(); }
});

test('双页右图活动时，收藏、复制、信息、Finder 与废纸篓都作用于右图', async () => {
  const api = install();
  const onDeleted = jest.fn();
  mockConfirmDialog().mockResolvedValue(true);
  const probe = mockOrientationProbes();
  try {
    render(<ImageViewer images={images} onDeleted={onDeleted} />);
    key('v');
    await probe.complete(images[0].name, images[1].name);
  } finally {
    probe.restore();
  }
  fireEvent.click(screen.getByAltText(images[1].name));
  key('c');
  key('c', { metaKey: true });
  act(() => window.dispatchEvent(new Event('pav:copy-image-path')));
  key('i');
  key('o');
  key('Backspace', { metaKey: true });
  expect(api.invoke).toHaveBeenCalledWith('copy-image-to-clipboard', images[1].path, 'file');
  expect(api.invoke).toHaveBeenCalledWith('copy-paths-to-clipboard', [images[1].path]);
  expect(api.invoke).toHaveBeenCalledWith('get-image-metadata', images[1].path);
  expect(api.invoke).toHaveBeenCalledWith('show-in-folder', images[1].path);
  await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('trash-image', {
    path: images[1].path, size: images[1].size, mtimeMs: images[1].mtimeMs
  }));
  await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(images[1]));
  await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('save-favorites', expect.objectContaining({
    images: expect.arrayContaining([expect.objectContaining({ path: images[1].path })])
  }), null));
});

test('收藏列表与网格共用图片选区、列头排序与批量取消收藏', async () => {
  const api = install();
  api.invoke.mockImplementationOnce(async () => ({ images }));
  const { container, rerender } = render(<FavoritesPage viewMode="list" />);
  fireEvent.click(await screen.findByRole('button', { name: '单张图片 4' }));
  fireEvent.click(screen.getByRole('columnheader', { name: /名称/ }));
  const rows = [...container.querySelectorAll('.fav-row')];
  fireEvent.click(rows[0], { metaKey: true });
  fireEvent.click(rows[2], { shiftKey: true });
  expect(container.querySelectorAll('.fav-row.selected')).toHaveLength(3);
  await act(async () => rerender(<FavoritesPage viewMode="grid" />));
  expect(container.querySelectorAll('.grid-card.selected')).toHaveLength(3);
  await act(async () => copy());
  expect(api.invoke).toHaveBeenCalledWith('copy-images-to-clipboard', expect.arrayContaining(
    rows.slice(0, 3).map(row => images.find(image => row.textContent.includes(image.name)).path)
  ));
  fireEvent.contextMenu(container.querySelector('.grid-card.selected'));
  fireEvent.click(screen.getByRole('menuitem', { name: '取消收藏 3 张' }));
  await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('save-favorites', expect.objectContaining({
    images: expect.arrayContaining([expect.objectContaining({ name: expect.any(String) })])
  }), null));
  expect(api.invoke.mock.calls.find(([channel]) => channel === 'save-favorites')[1].images).toHaveLength(1);
  expect(api.invoke.mock.calls.some(([channel]) => channel === 'trash-image')).toBe(false);
});

test('列表全选只选照片，裸退格不会删除，⌘⌫ 也不包含文件夹或其他文件', async () => {
  const api = install();
  const originalInvoke = api.invoke.getMockImplementation();
  api.invoke.mockImplementation(async (channel, ...args) => {
    if (channel === 'list-directory-files-v1') return { success: true, files: [{ name: 'notes.txt', kind: 'document' }] };
    const response = await originalInvoke(channel, ...args);
    if (channel === 'get-directory-level-v1') return { ...response, data: {
      ...response.data, children: [{ name: '相册', ref: { relativePath: '相册' } }],
      facts: { ...response.data.facts, childDirectoryCount: 1 }
    } };
    return response;
  });
  const confirm = mockConfirmDialog().mockResolvedValue(true);
  const listHeight = jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(340);
  try {
    const { container } = render(page('list'));
    await screen.findByText('notes.txt');
    const folder = screen.getByText('相册').closest('.folder-row');
    const other = screen.getByText('notes.txt').closest('.folder-row');
    fireEvent.click(folder);
    act(() => window.dispatchEvent(new CustomEvent('pav:select-all-images', { cancelable: true })));
    expect(container.querySelectorAll('.folder-row.selected')).toHaveLength(4);
    expect(folder).not.toHaveClass('selected');
    expect(other).not.toHaveClass('selected');
    key('Backspace');
    key('Delete', { repeat: true });
    expect(confirm).not.toHaveBeenCalled();
    await act(async () => key('Backspace', { metaKey: true }));
    const trashed = api.invoke.mock.calls.filter(([channel]) => channel === 'trash-image').map(([, target]) => target.path);
    expect(trashed.sort()).toEqual(images.map(image => image.path).sort());
  } finally {
    listHeight.mockRestore();
  }
});

test('横图单独显示，返回时恢复原来的双页配对，右图旋转不改变左图', async () => {
  install();
  const probe = mockOrientationProbes({ [images[2].name]: [1200, 800] });
  let container;
  try {
    ({ container } = render(<ImageViewer images={images} />));
    key('v');
    await probe.complete(...images.map(image => image.name));
  } finally {
    probe.restore();
  }
  const first = screen.getByAltText(images[0].name);
  const right = screen.getByAltText(images[1].name);
  fireEvent.click(right);
  key('e');
  expect(right.style.transform).toContain('rotate(90deg)');
  expect(first.style.transform).toContain('rotate(0deg)');
  key('ArrowRight');
  expect(screen.getByAltText(images[2].name)).toBeInTheDocument();
  expect(container.querySelector('[data-viewer-page="right"]')).toBeNull();
  key('ArrowLeft');
  expect(container.querySelector('[data-viewer-page="right"] img')).toHaveAttribute('alt', images[1].name);
  await act(async () => {});
});

test('翻到未解码的照片时保留上一帧，只预解码附近图片', async () => {
  install();
  const album = Array.from({ length: 12 }, (_, index) => ({
    path: '/photos/' + index + '.jpg', name: index + '.jpg'
  }));
  const preloads = [];
  const decode = HTMLImageElement.prototype.decode;
  HTMLImageElement.prototype.decode = function () {
    preloads.push(this);
    return new Promise(() => {});
  };
  try {
    const { container } = render(<ImageViewer images={album} />);
    expect(preloads).toHaveLength(5);
    loadImage(screen.getByAltText(album[0].name), 400, 500);
    key('ArrowRight');
    expect(screen.getByText('正在加载…')).toBeInTheDocument();
    expect(container.querySelector('.viewer-previous img')).toHaveAttribute('src', preloads[0].src);
    expect(preloads.filter(image => image.getAttribute('src'))).toHaveLength(5);
    loadImage(screen.getByAltText(album[1].name), 400, 500);
    expect(container.querySelector('.viewer-previous')).toBeNull();
    expect(screen.queryByText('正在加载…')).not.toBeInTheDocument();
    await act(async () => {});
  } finally {
    if (decode) HTMLImageElement.prototype.decode = decode;
    else delete HTMLImageElement.prototype.decode;
  }
});
