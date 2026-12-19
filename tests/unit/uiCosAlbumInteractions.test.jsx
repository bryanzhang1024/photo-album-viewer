import { mockConfirmDialog } from '../helpers/confirmDialogMock';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import CosSetAlbumPage from '../../src/ui/features/cos/CosSetAlbumPage';

function makeImages(count, directory = 'album') {
  return Array.from({ length: count }, (_, index) => {
    const name = `${index + 1}.jpg`;
    return { path: `/cos/${directory}/${name}`, name, size: 100, mtimeMs: 1000 };
  });
}

function setup(photos = makeImages(3), overrides = {}, props = {}) {
  window.localStorage.clear();
  const api = {
    platform: 'darwin',
    send: jest.fn(),
    invoke: jest.fn(async (channel, ...args) => {
      if (overrides[channel]) return overrides[channel](...args);
      if (channel === 'cos-get-set') return { id: 'set-a', displayName: '测试套图' };
      if (channel === 'cos-get-set-images') {
        const { offset, limit } = args[1];
        return {
          images: photos.slice(offset, offset + limit),
          totalCount: photos.length,
          hasMore: offset + limit < photos.length
        };
      }
      if (channel === 'load-favorites') return { folders: [], albums: [], images: [] };
      if (channel === 'trash-image') return { success: true };
      return null;
    })
  };
  window.electronAPI = api;
  render(<CosSetAlbumPage setId="set-a" {...props} />);
  return api;
}

const cover = (name) => screen.getByText(name).closest('.grid-card').querySelector('.grid-card-cover');
const selectPhotos = (...names) => names.forEach((name) => {
  const label = screen.getByText(name);
  fireEvent(label, new MouseEvent('pointerdown', { bubbles: true, button: 0, metaKey: true }));
  fireEvent(label, new MouseEvent('pointerup', { bubbles: true, button: 0, metaKey: true }));
  fireEvent.click(label, { metaKey: true });
});

afterEach(() => {
  jest.restoreAllMocks();
  delete window.electronAPI;
});

test('Cos 套内重新进入时恢复「大小」排序和方向', async () => {
  const api = setup();
  await screen.findByText('1.jpg');
  fireEvent.change(screen.getByRole('combobox', { name: '排序' }), { target: { value: 'size' } });
  await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('cos-get-set-images', 'set-a',
    expect.objectContaining({ sortBy: 'size', sortDirection: 'desc' })));
  fireEvent.click(screen.getByRole('button', { name: '降序，点击改为升序' }));
  await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('cos-get-set-images', 'set-a',
    expect.objectContaining({ sortBy: 'size', sortDirection: 'asc' })));

  cleanup();
  api.invoke.mockClear();
  const view = render(<CosSetAlbumPage setId="set-a" />);
  await screen.findByText('1.jpg');
  expect(screen.getByRole('combobox', { name: '排序' })).toHaveValue('size');
  expect(api.invoke).toHaveBeenCalledWith('cos-get-set-images', 'set-a',
    expect.objectContaining({ sortBy: 'size', sortDirection: 'asc' }));

  api.invoke.mockClear();
  view.rerender(<CosSetAlbumPage setId="set-b" />);
  await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('cos-get-set-images', 'set-b',
    expect.objectContaining({ sortBy: 'name', sortDirection: 'asc' })));
  expect(api.invoke).not.toHaveBeenCalledWith('cos-get-set-images', 'set-b',
    expect.objectContaining({ sortBy: 'size' }));
});

test('从署名类型列表进入时，相邻套图和随机套图使用同一份类型与搜索条件', async () => {
  const options = { coserId: 'person:a', type: '写真合集', query: '春',
    sortBy: 'intakeAt', sortDirection: 'desc' };
  const origin = { viewKind: 'cosers', type: options.type, list: {
    kind: 'cos-sets', viewKind: 'cosers', entity: { id: 'person:a', name: 'A' }
  } };
  const onNavigateSet = jest.fn();
  const scoped = (ids) => query => query.type === options.type ? ids : ['set-a', 'wrong-type'];
  const api = setup(makeImages(3), {
    'cos-list-set-ids': scoped(['set-prev', 'set-a', 'set-next']),
    'cos-list-random-set-ids': scoped(['set-a', 'set-random'])
  }, { options, origin, onNavigateSet, searchQuery: '套内搜索' });

  for (const [button, setId] of [['上一套', 'set-prev'], ['下一套', 'set-next'], ['随机一套', 'set-random']]) {
    const control = await screen.findByRole('button', { name: button });
    await waitFor(() => expect(control).toBeEnabled());
    fireEvent.click(control);
    await waitFor(() => expect(onNavigateSet).toHaveBeenLastCalledWith(expect.objectContaining({ setId, options, origin })));
  }
  expect(api.invoke).toHaveBeenCalledWith('cos-list-set-ids', options);
  expect(api.invoke).toHaveBeenCalledWith('cos-list-random-set-ids', options);
});

test('另一窗口开启隐藏自拍时保留已打开的自拍，只跳转到筛选后仍可见的套图', async () => {
  const options = { workId: 'work:原作', query: '春', sortBy: 'name', sortDirection: 'asc' };
  const onNavigateSet = jest.fn();
  const api = setup(makeImages(3), {
    'cos-list-set-ids': query => query.hideSelfies
      ? ['visible-prev', 'visible-next']
      : ['visible-prev', 'selfie-prev', 'set-a', 'selfie-next', 'visible-next'],
    'cos-list-random-set-ids': query => query.hideSelfies ? ['visible-next'] : ['selfie-next']
  }, { options, onNavigateSet });
  await screen.findByText('1.jpg');
  await waitFor(() => expect(screen.getByText('3 / 5')).toBeInTheDocument());

  fireEvent(window, new StorageEvent('storage', { key: 'pav.cos.hideSelfies.v1', newValue: '1' }));
  const filtered = { ...options, hideSelfies: true };
  await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('cos-list-set-ids', filtered));
  await waitFor(() => expect(screen.getByRole('button', { name: '下一套' })).toBeEnabled());
  expect(screen.getByText('1.jpg')).toBeInTheDocument();
  expect(onNavigateSet).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '下一套' }));
  await waitFor(() => expect(onNavigateSet).toHaveBeenLastCalledWith(expect.objectContaining({ setId: 'visible-next' })));
  fireEvent.click(screen.getByRole('button', { name: '上一套' }));
  await waitFor(() => expect(onNavigateSet).toHaveBeenLastCalledWith(expect.objectContaining({ setId: 'visible-prev' })));
  fireEvent.click(screen.getByRole('button', { name: '随机一套' }));
  await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('cos-list-random-set-ids', filtered));
  await waitFor(() => expect(onNavigateSet).toHaveBeenLastCalledWith(expect.objectContaining({ setId: 'visible-next' })));
});

test('从收藏打开的套图不查询普通队列，也不受隐藏自拍影响', async () => {
  const favoriteNavigation = { index: 0, count: 2, move: jest.fn() };
  const api = setup(makeImages(3), {}, { origin: { viewKind: 'favorites' }, favoriteNavigation });
  await screen.findByText('1.jpg');
  fireEvent(window, new StorageEvent('storage', { key: 'pav.cos.hideSelfies.v1', newValue: '1' }));
  fireEvent.click(screen.getByRole('button', { name: '下一套' }));
  expect(favoriteNavigation.move).toHaveBeenCalledWith(1);
  expect(api.invoke.mock.calls.map(([channel]) => channel)).not.toContain('cos-list-set-ids');
  expect(screen.queryByRole('button', { name: '随机一套' })).not.toBeInTheDocument();
});

test('隐藏自拍切换使尚未完成的旧随机查询失效', async () => {
  let resolveRandom;
  const onNavigateSet = jest.fn();
  const api = setup(makeImages(3), {
    'cos-list-set-ids': () => ['set-a'],
    'cos-list-random-set-ids': () => new Promise(resolve => { resolveRandom = resolve; })
  }, { onNavigateSet });
  await screen.findByText('1.jpg');
  fireEvent.click(screen.getByRole('button', { name: '随机一套' }));
  fireEvent(window, new StorageEvent('storage', { key: 'pav.cos.hideSelfies.v1', newValue: '1' }));
  await waitFor(() => expect(api.invoke).toHaveBeenCalledWith('cos-list-set-ids', { hideSelfies: true }));
  await act(async () => { resolveRandom(['hidden-selfie']); });
  expect(onNavigateSet).not.toHaveBeenCalled();
  expect(api.invoke).not.toHaveBeenCalledWith('cos-get-set', 'hidden-selfie');
});

test.each([
  [['set-a', 'set-b'], 'Home', 'ArrowRight', 'ArrowLeft', 'ArrowRight', '1.jpg', '上一套'],
  [['set-b', 'set-a'], 'End', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', '3.jpg', '下一套']
])('Cos 在套图边缘 %j 用方向键步进高亮，⌥方向键只负责切套', async (
  ids, jump, step, outer, inner, name, disabledButton
) => {
  const onNavigateSet = jest.fn();
  setup(makeImages(3), { 'cos-list-set-ids': () => ids }, { options: {}, onNavigateSet });
  await screen.findByText('2.jpg');
  await waitFor(() => expect(screen.getByRole('button', { name: disabledButton === '上一套' ? '下一套' : '上一套' })).toBeEnabled());
  expect(screen.getByRole('button', { name: disabledButton })).toBeDisabled();
  const edge = screen.getByText(name).closest('.grid-card');
  fireEvent.keyDown(window, { key: jump });
  fireEvent.keyDown(window, { key: step });
  expect(screen.getByText('2.jpg').closest('.grid-card')).toHaveClass('selected');
  fireEvent.keyDown(window, { key: outer });
  fireEvent.keyDown(window, { key: outer });
  expect(edge).toHaveClass('selected');
  expect(onNavigateSet).not.toHaveBeenCalled();

  fireEvent.keyDown(window, { key: outer, altKey: true });
  expect(onNavigateSet).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: inner, altKey: true });
  await waitFor(() => expect(onNavigateSet).toHaveBeenCalledWith(expect.objectContaining({ setId: 'set-b' })));
  onNavigateSet.mockClear();
  const alias = inner === 'ArrowLeft' ? 'A' : 'd';
  fireEvent.keyDown(window, { key: alias, repeat: true });
  await act(async () => {});
  expect(onNavigateSet).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: alias });
  await waitFor(() => expect(onNavigateSet).toHaveBeenCalledWith(expect.objectContaining({ setId: 'set-b' })));
  expect(edge).toHaveClass('selected');
  fireEvent.keyDown(window, { key: 'Enter' });
  expect(within(await screen.findByRole('dialog', { name: '大图查看器' })).getByAltText(name)).toBeInTheDocument();
});

test('Cos 原图拖拽发送选中的所有路径，未选照片只拖出自己', async () => {
  const photos = makeImages(3);
  const api = setup(photos);
  await screen.findByText('1.jpg');
  selectPhotos('1.jpg', '2.jpg');
  expect(cover('2.jpg')).toHaveAttribute('draggable', 'true');
  fireEvent(cover('2.jpg'), new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
  fireEvent.dragStart(cover('2.jpg'));
  expect(cover('3.jpg')).toHaveAttribute('draggable', 'true');
  fireEvent(cover('3.jpg'), new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
  fireEvent.dragStart(cover('3.jpg'));
  expect(api.send.mock.calls).toEqual([
    ['drag-images', [photos[0].path, photos[1].path]],
    ['drag-images', [photos[2].path]]
  ]);
});

test.each(['⌘⌫', '右键菜单'])('Cos 通过 %s 确认后批量删除并更新张数和选区', async (action) => {
  const photos = makeImages(3);
  const api = setup(photos);
  const confirm = mockConfirmDialog().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await screen.findByText('1.jpg');
  selectPhotos('1.jpg', '2.jpg');
  const trigger = () => {
    if (action === '右键菜单') {
      fireEvent.contextMenu(cover('2.jpg'));
      fireEvent.click(screen.getByRole('menuitem', { name: '移到废纸篓' }));
    } else {
      const grid = screen.getByLabelText('文件网格');
      expect(grid).toHaveFocus();
      fireEvent.keyDown(grid, { key: 'Backspace', metaKey: true });
    }
  };
  const grid = screen.getByLabelText('文件网格');
  fireEvent.keyDown(grid, { key: 'Backspace' });
  fireEvent.keyDown(grid, { key: 'Delete', repeat: true });
  fireEvent.keyDown(grid, { key: 'Backspace', metaKey: true, repeat: true });
  expect(confirm).not.toHaveBeenCalled();
  trigger();
  await act(async () => {});
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: '将 2 张图片移到废纸篓？' }));
  expect(api.invoke.mock.calls.filter(([channel]) => channel === 'trash-image')).toEqual([]);

  trigger();
  await waitFor(() => expect(screen.queryByText('2.jpg')).not.toBeInTheDocument());
  expect(screen.queryByText('1.jpg')).not.toBeInTheDocument();
  expect(screen.getByText('3.jpg')).toBeInTheDocument();
  expect(screen.getByText('1 张照片')).toBeInTheDocument();
  expect(screen.queryByText(/已选/)).not.toBeInTheDocument();
  expect(api.invoke.mock.calls.filter(([channel]) => channel === 'trash-image')).toEqual([
    ['trash-image', { path: photos[0].path, size: 100, mtimeMs: 1000 }],
    ['trash-image', { path: photos[1].path, size: 100, mtimeMs: 1000 }]
  ]);
});

test('Cos 批量删除只移除成功的照片，保留失败照片的选中状态', async () => {
  const photos = makeImages(3, 'partial-trash');
  setup(photos, { 'trash-image': (target) => ({ success: (target.path || target) !== photos[1].path }) });
  mockConfirmDialog().mockResolvedValue(true);
  await screen.findByText('1.jpg');
  selectPhotos('1.jpg', '2.jpg');
  fireEvent.keyDown(screen.getByLabelText('文件网格'), { key: 'Backspace', metaKey: true });

  expect(await screen.findByText('已移到废纸篓 1 张 · 失败 1 张')).toBeInTheDocument();
  expect(screen.queryByText('1.jpg')).not.toBeInTheDocument();
  expect(screen.getByText('2.jpg').closest('.grid-card')).toHaveClass('selected');
  expect(screen.getByText('3.jpg').closest('.grid-card')).not.toHaveClass('selected');
  expect(screen.getByText('2 张照片')).toBeInTheDocument();
});

test('Cos 跳过被同名替换的图片，与普通失败区分', async () => {
  const photos = makeImages(3, 'changed-trash');
  setup(photos, { 'trash-image': (target) => target.path === photos[0].path
    ? { success: true }
    : { success: false, skipped: true, conflict: 'file-changed' } });
  mockConfirmDialog().mockResolvedValue(true);
  await screen.findByText('1.jpg');
  selectPhotos('1.jpg', '2.jpg');
  fireEvent.keyDown(screen.getByLabelText('文件网格'), { key: 'Delete' });

  expect(await screen.findByText('已移到废纸篓 1 张 · 1 张图片已变化，已跳过（请刷新后重试）')).toBeInTheDocument();
  expect(screen.queryByText('1.jpg')).not.toBeInTheDocument();
  expect(screen.getByText('2.jpg').closest('.grid-card')).toHaveClass('selected');
});

test('Cos ⌘R 将同一路径替换后的新修改时间传给缩略图加载', async () => {
  const [photo] = makeImages(1, 'replacement');
  const api = setup([], {
    'cos-get-set-images': (id, options) => ({
      images: [{ ...photo, mtimeMs: options.forceRefresh ? 2000 : 1000 }],
      totalCount: 1, hasMore: false
    }),
    'get-thumbnail': (path, priority, mtimeMs) => `file:///thumb-${mtimeMs}.jpg`
  });
  await screen.findByText('1.jpg');
  await waitFor(() => expect(cover('1.jpg').querySelector('img')?.src).toBe('file:///thumb-1000.jpg'));

  fireEvent(window, new Event('pav:refresh'));
  await waitFor(() => expect(cover('1.jpg').querySelector('img')?.src).toBe('file:///thumb-2000.jpg'));
  expect(api.invoke).toHaveBeenCalledWith('cos-get-set-images', 'set-a', expect.objectContaining({ forceRefresh: true }));
  expect(api.invoke).toHaveBeenCalledWith('get-thumbnail', photo.path, 0, 2000, { size: photo.size });
});

test('Cos 大套图按 R 可加载跨过两页的随机目标，再切到该照片', async () => {
  const photos = makeImages(300, 'large');
  const api = setup(photos);
  await screen.findByText('1.jpg');
  fireEvent.click(screen.getByText('1.jpg'));
  const viewer = screen.getByRole('dialog', { name: '大图查看器' });
  expect(within(viewer).getByAltText('1.jpg')).toBeInTheDocument();
  jest.spyOn(Math, 'random').mockReturnValue(0.999);
  fireEvent.keyDown(window, { key: 'r' });

  expect(await within(viewer).findByAltText('300.jpg')).toBeInTheDocument();
  expect(api.invoke.mock.calls.filter(([channel]) => channel === 'cos-get-set-images')
    .map(([, , { offset }]) => offset)).toEqual([0, 120, 240]);
});

test('Cos 大套图随机目标加载期间主动翻页，加载结束后不跳走', async () => {
  const photos = makeImages(130, 'cancel-random');
  let finishAppend;
  setup([], {
    'cos-get-set-images': (id, { offset }) => {
      if (offset === 0) return { images: photos.slice(0, 120), totalCount: 130, hasMore: true };
      return new Promise((resolve) => {
        finishAppend = () => resolve({ images: photos.slice(offset), totalCount: 130, hasMore: false });
      });
    }
  });
  await screen.findByText('1.jpg');
  fireEvent.click(screen.getByText('1.jpg'));
  const viewer = within(screen.getByRole('dialog', { name: '大图查看器' }));
  jest.spyOn(Math, 'random').mockReturnValue(0.999);
  fireEvent.keyDown(window, { key: 'r' });
  expect(finishAppend).toBeDefined();

  fireEvent.keyDown(window, { key: 'ArrowRight' });
  await act(async () => { finishAppend(); });
  expect(viewer.getByAltText('2.jpg')).toBeInTheDocument();
  expect(viewer.queryByAltText('130.jpg')).not.toBeInTheDocument();
});


test('Cos End 可滚到未挂载的照片，Space 预览后恢复最后看的选中项', async () => {
  jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(640);
  jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(320);
  jest.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function () {
    return parseFloat(this.querySelector('.folder-scroll-inner')?.style.height) || 320;
  });
  setup(makeImages(80));
  await screen.findByText('1.jpg');
  expect(screen.queryByText('80.jpg')).not.toBeInTheDocument();
  const grid = screen.getByLabelText('文件网格');
  grid.focus();
  fireEvent.keyDown(grid, { key: 'End' });
  expect((await screen.findByText('80.jpg')).closest('.grid-card')).toHaveClass('selected');
  expect(grid.scrollTop).toBeGreaterThan(0);

  fireEvent.keyDown(grid, { key: ' ' });
  const viewer = screen.getByRole('dialog', { name: '大图查看器' });
  expect(within(viewer).getByAltText('80.jpg')).toBeInTheDocument();
  fireEvent.keyDown(viewer, { key: 'ArrowRight' });
  fireEvent.keyDown(viewer, { key: ' ' });
  expect((await screen.findByText('1.jpg')).closest('.grid-card')).toHaveClass('selected');
  expect(grid.scrollTop).toBeLessThanOrEqual(16);
});

test('Cos 在网格外的非输入控件仍能用 Del 删除多选', async () => {
  const photos = makeImages(3);
  const api = setup(photos);
  mockConfirmDialog().mockResolvedValue(true);
  await screen.findByText('1.jpg');
  selectPhotos('1.jpg', '2.jpg');
  const outside = screen.getByRole('button', { name: '全部作品' });
  outside.focus();
  expect(outside).toHaveFocus();
  fireEvent.keyDown(outside, { key: 'Delete' });
  await waitFor(() => expect(api.invoke.mock.calls.filter(([channel]) => channel === 'trash-image')).toEqual([
    ['trash-image', { path: photos[0].path, size: 100, mtimeMs: 1000 }],
    ['trash-image', { path: photos[1].path, size: 100, mtimeMs: 1000 }]
  ]));
});

test('Cos 分页期间前缀删图时从头重读，不跳过移动到旧 offset 之前的照片', async () => {
  const photos = makeImages(122);
  let reads = 0;
  const api = setup([], {
    'cos-get-set-images': (id, { offset, limit }) => {
      const snapshot = reads++ === 0 ? photos : photos.slice(1);
      return {
        snapshotRev: reads === 1 ? 1 : 2, images: snapshot.slice(offset, offset + limit),
        totalCount: snapshot.length, hasMore: offset + limit < snapshot.length
      };
    }
  });
  await screen.findByText('1.jpg');
  fireEvent.keyDown(window, { key: 'End' });
  fireEvent.keyDown(window, { key: 'Enter' });
  const viewer = within(screen.getByRole('dialog', { name: '大图查看器' }));
  expect(viewer.getByAltText('120.jpg')).toBeInTheDocument();
  fireEvent.keyDown(window, { key: 'ArrowRight' });
  expect(await viewer.findByAltText('121.jpg')).toBeInTheDocument();
  expect(api.invoke.mock.calls.filter(([channel]) => channel === 'cos-get-set-images')
    .map(([, , { offset }]) => offset)).toEqual([0, 120, 0]);
});

test('Cos 网格 R 可打开尚未加载的随机照片', async () => {
  const api = setup(makeImages(300));
  await screen.findByText('1.jpg');
  jest.spyOn(Math, 'random').mockReturnValue(0.999);
  fireEvent.keyDown(window, { key: 'r' });
  const viewer = within(await screen.findByRole('dialog', { name: '大图查看器' }));
  expect(viewer.getByAltText('300.jpg')).toBeInTheDocument();
  expect(api.invoke.mock.calls.filter(([channel]) => channel === 'cos-get-set-images')
    .map(([, , { offset }]) => offset)).toEqual([0, 120, 240]);
});

test('Cos 查看器翻页失败不把错误塞到底层网格，重试后继续留在查看器', async () => {
  const photos = makeImages(122);
  let failAppend = true;
  setup([], {
    'cos-get-set-images': (id, { offset, limit }) => {
      if (offset && failAppend) {
        failAppend = false;
        return { success: false, error: '临时读取失败' };
      }
      return { images: photos.slice(offset, offset + limit), totalCount: photos.length, hasMore: offset + limit < photos.length };
    }
  });
  await screen.findByText('1.jpg');
  fireEvent.keyDown(window, { key: 'End' });
  fireEvent.keyDown(window, { key: 'Enter' });
  const viewer = within(screen.getByRole('dialog', { name: '大图查看器' }));
  fireEvent.keyDown(window, { key: 'ArrowRight' });
  expect(await viewer.findByRole('alert')).toHaveTextContent('加载后续图片失败');
  expect(document.querySelector('.folder-state.error')).toBeNull();
  fireEvent.click(viewer.getByRole('button', { name: '重试' }));
  expect(await viewer.findByAltText('121.jpg')).toBeInTheDocument();
  expect(viewer.queryByRole('alert')).not.toBeInTheDocument();
});

test('套内改词不解绑副本，查看器只翻匹配照片并回到最后一张', async () => {
  const photos = makeImages(5);
  const matching = [photos[0], photos[3]];
  let finishOld;
  const api = {
    platform: 'darwin',
    invoke: jest.fn(async (channel, _, options) => {
      if (channel === 'cos-get-set') return { id: 'set-a', displayName: '测试套图' };
      if (channel !== 'cos-get-set-images') return null;
      if (options.searchQuery === '旧词') return new Promise(resolve => { finishOld = resolve; });
      const images = options.searchQuery ? matching : photos;
      return { images, totalCount: images.length, locationId: 'bound-copy' };
    })
  };
  window.electronAPI = api;
  const view = render(<CosSetAlbumPage setId="set-a" />);
  await screen.findByText('2.jpg');
  const header = screen.getByRole('combobox', { name: '排序' });
  view.rerender(<CosSetAlbumPage setId="set-a" searchQuery="旧词" />);
  await waitFor(() => expect(finishOld).toBeDefined());
  view.rerender(<CosSetAlbumPage setId="set-a" searchQuery="jpg 选中" />);
  await screen.findByText('1.jpg');
  await act(async () => finishOld({ images: [photos[1]], totalCount: 1, locationId: 'stale-copy' }));
  expect(screen.getByRole('combobox', { name: '排序' })).toBe(header);
  expect(screen.queryByText('2.jpg')).not.toBeInTheDocument();
  expect(api.invoke).toHaveBeenCalledWith('cos-get-set-images', 'set-a', expect.objectContaining({
    locationId: 'bound-copy', searchQuery: 'jpg 选中'
  }));

  fireEvent.click(screen.getByText('1.jpg'));
  const viewer = await screen.findByRole('dialog', { name: '大图查看器' });
  fireEvent.keyDown(window, { key: 'ArrowRight' });
  expect(within(viewer).getByAltText('4.jpg')).toBeInTheDocument();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByText('4.jpg').closest('.grid-card')).toHaveClass('selected');
});
