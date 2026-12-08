import { mockConfirmDialog } from '../helpers/confirmDialogMock';
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import FavoritesPage from '../../src/ui/features/favorites/FavoritesPage';

const DATA = {
  folders: [
    { id: 'f1', kind: 'folder', path: '/A/x', name: '收藏的文件夹', addedAt: 3, imageCount: 8, sourceId: 'src_a', relativePath: 'x' }
  ],
  albums: [
    { id: 'a1', kind: 'photoSet', cosSetId: 'cos:set:test', path: '/A/y', name: '收藏的相簿', addedAt: 2, imageCount: 5, sourceId: 'src_a', relativePath: 'y' }
  ],
  images: [
    { id: 'i1', path: '/A/x/1.jpg', name: '1.jpg', size: 2048, addedAt: 1, albumName: 'x' }
  ]
};

function installMock() {
  window.electronAPI = {
    platform: 'darwin',
    invoke: jest.fn(async (channel) => {
      if (channel === 'load-favorites') return JSON.parse(JSON.stringify(DATA));
      if (channel === 'save-favorites') return { success: true };
      return { ok: true, data: {} };
    })
  };
}

describe('收藏页', () => {
  beforeEach(() => {
    window.localStorage.clear();
    installMock();
  });

  test('文件夹与相簿共用「文件夹」词，不再混用「相簿」', async () => {
    render(<FavoritesPage />);
    await screen.findByText('收藏的文件夹');
    expect(screen.getAllByText(/文件夹/).length).toBeGreaterThan(0);
    expect(screen.queryByText('相簿')).not.toBeInTheDocument();
  });

  test('图片分类使用窗口传入的视图模式', async () => {
    const { container, rerender } = render(<FavoritesPage />);
    await screen.findByText('收藏的文件夹');

    await userEvent.click(screen.getByRole('button', { name: /图片/ }));
    await waitFor(() => expect(container.querySelector('.vg-row')).toBeTruthy());

    rerender(<FavoritesPage viewMode="list" />);
    await waitFor(() => expect(container.querySelectorAll('.fav-row').length).toBe(1));
    expect(container.querySelector('.vg-row')).toBeNull();
  });

  test('收藏页可切换排序字段与方向', async () => {
    render(<FavoritesPage />);
    await screen.findByText('收藏的文件夹');

    const select = screen.getByRole('combobox', { name: '排序' });
    await userEvent.selectOptions(select, 'name');
    expect(select).toHaveValue('name');

    // 默认按收藏时间倒序，点一下变升序
    await userEvent.click(screen.getByRole('button', { name: /降序，点击改为升序/ }));
    expect(screen.getByRole('button', { name: /升序，点击改为降序/ })).toHaveAttribute('aria-pressed', 'false');
  });

  test('图片收藏不提供张数排序，回文件夹后仍可用', async () => {
    window.localStorage.setItem('pav.favsort.field', 'imageCount');
    render(<FavoritesPage />);
    await screen.findByText('收藏的文件夹');
    const select = screen.getByRole('combobox', { name: '排序' });
    expect(select).toHaveValue('imageCount');

    await userEvent.click(screen.getByRole('button', { name: '单张图片 1' }));
    expect(within(select).queryByRole('option', { name: '张数' })).not.toBeInTheDocument();
    expect(select).toHaveValue('addedAt');

    await userEvent.click(screen.getByRole('button', { name: '相册与套图 2' }));
    expect(within(select).getByRole('option', { name: '张数' })).toBeInTheDocument();
    await userEvent.selectOptions(select, 'imageCount');
    expect(select).toHaveValue('imageCount');
  });

  test('收藏查看器按当前图片显示所属和目录，删除后继续显示剩余图片', async () => {
    const images = [
      { ...DATA.images[0], albumName: '第一套', albumPath: '/old/x', addedAt: 2 },
      { id: 'i2', path: '/B/y/2.jpg', name: '2.jpg', addedAt: 1 }
    ];
    let favorites = { ...DATA, images, version: 1 };
    let onFavorites;
    window.electronAPI.on = (channel, listener) => {
      if (channel === 'favorites-updated') onFavorites = listener;
    };
    window.electronAPI.invoke.mockImplementation(async (channel, target) => {
      if (channel === 'load-favorites') return favorites;
      if (channel === 'trash-image') {
        const path = target.path || target;
        favorites = {
          ...favorites, images: favorites.images.filter(image => image.path !== path), version: favorites.version + 1
        };
        onFavorites(favorites);
        return { success: true };
      }
      return { ok: true };
    });
    mockConfirmDialog().mockResolvedValue(true);
    render(<FavoritesPage />);
    await userEvent.click(await screen.findByRole('button', { name: '单张图片 2' }));
    await userEvent.click(screen.getByText('2.jpg'));
    const viewer = within(screen.getByRole('dialog', { name: '大图查看器' }));
    await userEvent.keyboard('i');
    expect(viewer.getByText('y', { exact: true })).toBeInTheDocument();
    expect(viewer.getByText('/B/y')).toBeInTheDocument();

    await userEvent.click(viewer.getByRole('button', { name: '上一张' }));
    expect(viewer.getByText('第一套')).toBeInTheDocument();
    expect(viewer.getByText('/A/x')).toBeInTheDocument();

    await userEvent.click(viewer.getByRole('button', { name: '下一张' }));
    fireEvent.load(viewer.getByAltText('2.jpg'));
    await userEvent.keyboard('{Meta>}{Backspace}{/Meta}');
    await waitFor(() => expect(screen.queryByText('2.jpg')).not.toBeInTheDocument());
    expect(viewer.getByText('· 1 / 1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '单张图片 1' })).toBeInTheDocument();

    fireEvent.load(viewer.getByAltText('1.jpg'));
    await userEvent.keyboard('{Meta>}{Backspace}{/Meta}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('还没有收藏图片。')).toBeInTheDocument();
  });

  test('网格卡片与文件夹页共用同一套卡片（S4）', async () => {
    const { container } = render(<FavoritesPage />);
    await screen.findByText('收藏的文件夹');

    const cards = container.querySelectorAll('.grid-card');
    expect(cards.length).toBe(2);
    expect(container.querySelector('.fav-card')).toBeNull();
    expect(cards[0].querySelector('.grid-card-cover')).toBeTruthy();
    expect(cards[0].querySelector('.grid-card-name').textContent).toBe('收藏的文件夹');
    expect(cards[0].querySelector('.grid-card-meta').textContent).toBe('文件夹 · 8 张');
    expect(cards[1].querySelector('.grid-card-meta')).toHaveTextContent('Cos 套图 · 5 张');
    // 收藏页的卡都是已收藏状态，心形常显
    expect(cards[0].querySelector('.card-heart.favorited')).toBeTruthy();
  });

  test('三类收藏在网格和列表都区分断链与离线，断链图片不进入查看器', async () => {
    window.electronAPI.invoke.mockImplementation(async (channel) => {
      if (channel === 'load-favorites') return DATA;
      if (channel === 'inspect-favorites') return { items: [
        { collection: 'folders', id: 'f1', status: 'offline', reason: 'volume-unavailable' },
        { collection: 'albums', id: 'a1', status: 'missing' },
        { collection: 'images', id: 'i1', status: 'missing' }
      ] };
      if (channel === 'plan-favorite-repair') return { planId: 'single', items: [
        { collection: 'images', id: 'i1', oldPath: '/A/x/1.jpg', status: 'unresolved', candidates: [] }
      ] };
      return { ok: true };
    });
    const onOpenFolder = jest.fn();
    const { rerender } = render(<FavoritesPage onOpenFolder={onOpenFolder} />);

    expect(await screen.findByText('磁盘未连接')).toBeVisible();
    expect(screen.getByText('位置已失效')).toBeVisible();
    expect(screen.getByRole('button', { name: '修复 2 项失效' })).toBeVisible();
    await userEvent.click(screen.getByText('收藏的文件夹'));
    expect(onOpenFolder).toHaveBeenCalledWith(DATA.folders[0], 'folders', [
      { collection: 'folders', id: 'f1', name: DATA.folders[0].name },
      { collection: 'albums', id: 'a1', name: DATA.albums[0].name }
    ], 0);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    rerender(<FavoritesPage onOpenFolder={onOpenFolder} viewMode="list" />);
    expect(screen.getByText('磁盘未连接')).toBeVisible();
    expect(screen.getByText('位置已失效')).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: '单张图片 1' }));
    await userEvent.dblClick(screen.getByText('1.jpg'));
    const dialog = within(await screen.findByRole('dialog', { name: '定位与修复收藏' }));
    expect(dialog.getByText('暂未找到')).toBeVisible();
    expect(dialog.getByRole('button', { name: '选择新文件' })).toBeEnabled();
    expect(screen.queryByRole('dialog', { name: '大图查看器' })).not.toBeInTheDocument();
    expect(window.electronAPI.invoke).toHaveBeenCalledWith('plan-favorite-repair', { collection: 'images', id: 'i1' });
  });

  test('来源表异常只标记受影响的收藏，恢复后重新检查即可清除提示', async () => {
    let repaired = false;
    window.electronAPI.invoke.mockImplementation(async (channel) => {
      if (channel === 'load-favorites') return DATA;
      if (channel === 'inspect-favorites') return { items: [
        { collection: 'folders', id: 'f1', ...(repaired ? { status: 'available' }
          : { status: 'offline', reason: 'source-registry-unavailable' }) },
        { collection: 'albums', id: 'a1', status: 'available' }
      ] };
      return { ok: true };
    });
    render(<FavoritesPage />);

    expect(await screen.findByText('照片来源表不可用')).toBeVisible();
    expect(screen.getByText('收藏的相簿')).toBeVisible();
    repaired = true;
    fireEvent.focus(window);
    await waitFor(() => expect(screen.queryByText('照片来源表不可用')).not.toBeInTheDocument());
  });

  test('选新父目录后仅预选已验证项，可明确勾选待确认项、应用并撤销', async () => {
    const missing = { items: [
      { collection: 'albums', id: 'a1', status: 'missing' },
      { collection: 'images', id: 'i1', status: 'missing' }
    ] };
    const proposed = [
      { collection: 'albums', id: 'a1', oldPath: '/A/y', status: 'verified', candidates: [
        { id: 'target-album', path: '/new/y', reason: '同盘移动', verified: true }
      ] },
      { collection: 'images', id: 'i1', oldPath: '/A/x/1.jpg', status: 'review', candidates: [
        { id: 'target-image', path: '/new/x/1.jpg', reason: '名称相同，请确认', verified: false }
      ] }
    ];
    let data = { ...DATA, version: 1 };
    let status = missing;
    window.electronAPI.invoke.mockImplementation(async (channel, options) => {
      if (channel === 'load-favorites') return data;
      if (channel === 'inspect-favorites') return { ...status, version: data.version };
      if (channel === 'plan-favorite-repair') return options.selectionId
        ? { planId: 'manual', items: proposed }
        : { planId: 'nearby', items: [] };
      if (channel === 'choose-favorite-repair-location') return { selectionId: 'parent', path: '/new' };
      if (channel === 'commit-favorite-repair') {
        data = { ...data, version: 2 };
        status = { items: [] };
        return { success: true, data, batchId: 'batch', appliedCount: 2 };
      }
      if (channel === 'undo-favorite-repair') {
        data = { ...data, version: 3 };
        status = missing;
        return { success: true, data, restoredCount: 2, skippedCount: 0 };
      }
      return { ok: true };
    });
    render(<FavoritesPage />);

    await userEvent.click(await screen.findByRole('button', { name: '修复 2 项失效' }));
    const dialog = within(screen.getByRole('dialog', { name: '定位与修复收藏' }));
    await userEvent.click(dialog.getByRole('button', { name: '选择新文件夹批量定位' }));
    expect(await dialog.findByText('已验证可直接修复')).toBeVisible();
    expect(dialog.getByText('需要确认')).toBeVisible();
    expect(dialog.getByText('/A/y')).toBeVisible();
    expect(dialog.getByText('/new/y')).toBeVisible();
    const verified = dialog.getByRole('checkbox', { name: /\/new\/y/ });
    const review = dialog.getByRole('checkbox', { name: /\/new\/x\/1.jpg/ });
    expect(verified).toBeChecked();
    expect(review).not.toBeChecked();
    await userEvent.click(dialog.getByRole('button', { name: '取消全选' }));
    expect(verified).not.toBeChecked();
    await userEvent.click(dialog.getByRole('button', { name: '全选已验证' }));
    expect(verified).toBeChecked();
    expect(review).not.toBeChecked();
    await userEvent.click(review);
    await userEvent.click(dialog.getByRole('button', { name: '应用 2 项修复' }));
    expect(await screen.findByText('已修复 2 个收藏位置')).toBeVisible();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(window.electronAPI.invoke).toHaveBeenCalledWith('commit-favorite-repair', { planId: 'manual', selections: [
      { collection: 'albums', id: 'a1', candidateId: 'target-album' },
      { collection: 'images', id: 'i1', candidateId: 'target-image' }
    ] });

    await userEvent.click(screen.getByRole('button', { name: '撤销本次修复' }));
    expect(await screen.findByText('已撤销 2 个收藏位置的修复')).toBeVisible();
    expect(await screen.findByRole('button', { name: '修复 2 项失效' })).toBeInTheDocument();
    expect(window.electronAPI.invoke).toHaveBeenCalledWith('undo-favorite-repair', { batchId: 'batch' });
  });

  test('查看器用已验证的有效地址，并跳过不可用的相邻图片', async () => {
    const images = [
      { ...DATA.images[0], addedAt: 3 },
      { id: 'i2', path: '/old/2.jpg', name: '2.jpg', addedAt: 2 },
      { id: 'i3', path: '/old/3.jpg', name: '3.jpg', addedAt: 1 }
    ];
    const items = [
      { collection: 'images', id: 'i1', status: 'available', path: '/valid/album/1.jpg' },
      { collection: 'images', id: 'i2', status: 'offline', reason: 'unreadable' },
      { collection: 'images', id: 'i3', status: 'available', path: '/valid/album/3.jpg' }
    ];
    window.electronAPI.invoke.mockImplementation(async (channel, request) => {
      if (channel === 'load-favorites') return { ...DATA, images };
      if (channel === 'inspect-favorites') return { items: request?.id
        ? items.filter((item) => item.id === request.id)
        : items };
      return { ok: true };
    });
    render(<FavoritesPage />);
    await userEvent.click(await screen.findByRole('button', { name: '单张图片 3' }));
    expect(await screen.findByText('暂不可读')).toBeVisible();
    await userEvent.click(screen.getByText('1.jpg'));
    const viewer = within(await screen.findByRole('dialog', { name: '大图查看器' }));
    await userEvent.keyboard('i');
    expect(viewer.getByText('/valid/album')).toBeInTheDocument();
    await userEvent.click(viewer.getByRole('button', { name: '下一张' }));
    expect(viewer.getByText('3.jpg', { selector: '.viewer-title' })).toBeVisible();
    expect(viewer.getByText('· 2 / 2')).toBeVisible();
  });

  test('打开图片前重新检查，刚失效的位置不会传给查看器', async () => {
    const available = { collection: 'images', id: 'i1', status: 'available', path: DATA.images[0].path };
    let finishFullCheck;
    const fullCheck = new Promise((resolve) => { finishFullCheck = resolve; });
    window.electronAPI.invoke.mockImplementation(async (channel, request) => {
      if (channel === 'load-favorites') return DATA;
      if (channel === 'inspect-favorites') return request?.id
        ? { items: [{ ...available, status: 'missing' }] }
        : fullCheck;
      if (channel === 'plan-favorite-repair') return { planId: 'single', items: [] };
      return { ok: true };
    });
    render(<FavoritesPage />);
    await userEvent.click(await screen.findByRole('button', { name: '单张图片 1' }));
    await userEvent.click(screen.getByText('1.jpg'));
    expect(await screen.findByRole('dialog', { name: '定位与修复收藏' })).toBeVisible();
    expect(screen.queryByRole('dialog', { name: '大图查看器' })).not.toBeInTheDocument();
    // A slow whole-list result started earlier must not overwrite the per-item check.
    await act(async () => finishFullCheck({ items: [available] }));
    expect(screen.getByText('位置已失效')).toBeInTheDocument();
  });
});


test.each(['grid', 'list'])('收藏 %s 退出查看器可跳回已离开渲染窗口的照片', async (viewMode) => {
  installMock();
  const dimension = (name, value) => jest.spyOn(HTMLElement.prototype, name, 'get').mockReturnValue(value);
  const mocks = [dimension('clientWidth', 800), dimension('clientHeight', 340), dimension('scrollHeight', 12000)];
  try {
    const invoke = window.electronAPI.invoke.getMockImplementation();
    const images = Array.from({ length: 120 }, (_, index) => ({
      id: 'i' + index, path: '/A/x/' + index + '.jpg', name: index + '.jpg', addedAt: index
    }));
    window.electronAPI.invoke.mockImplementation((channel) => (
      channel === 'load-favorites' ? Promise.resolve({ ...DATA, images }) : invoke(channel)
    ));
    const { container } = render(<FavoritesPage viewMode={viewMode} />);
    await userEvent.click(await screen.findByRole('button', { name: /单张图片/ }));
    const first = (await screen.findByText('119.jpg')).closest('[data-key]');
    expect(container.querySelector('[data-key="i0"]')).toBeNull();
    if (viewMode === 'grid') await userEvent.click(first);
    else await userEvent.dblClick(first);
    const viewer = await screen.findByRole('dialog', { name: '大图查看器' });
    await userEvent.keyboard('{ArrowLeft}{Escape}');
    expect(viewer).not.toBeInTheDocument();
    expect(await screen.findByText('0.jpg')).toHaveTextContent('0.jpg');
    expect(container.querySelector('[data-key="i0"]')).toHaveClass('selected');
    const scroller = screen.getByLabelText(viewMode === 'grid' ? '文件网格' : '收藏列表');
    expect(scroller.scrollTop).toBeGreaterThan(0);
  } finally {
    mocks.forEach(mock => mock.mockRestore());
  }
});

test('收藏页取消同目录的新版 Cos 套图，只移除被点击的套图', async () => {
  const old = { ...DATA.albums[0], name: '旧套图' };
  const replacement = { ...old, name: '新套图', id: 'a2', cosSetId: 'cos:set:replacement' };
  let data = { ...DATA, albums: [old, replacement], version: 1 };
  window.electronAPI = { invoke: jest.fn(async (channel, payload) => {
    if (channel === 'load-favorites') return data;
    if (channel === 'save-favorites') {
      data = { ...payload, version: 2 };
      return { success: true, data };
    }
    return { items: [] };
  }) };
  render(<FavoritesPage />);
  const card = (await screen.findByText('新套图')).closest('.grid-card');
  await userEvent.click(within(card).getByRole('button', { name: '取消收藏' }));
  expect(screen.getByText('旧套图')).toBeVisible();
  expect(screen.queryByText('新套图')).not.toBeInTheDocument();
  expect(data.albums).toEqual([old]);
});

test('收藏页接受从备份恢复的较低版本，并重新显示失效标记', async () => {
  let emit;
  let data = { ...DATA, version: 8, broadcastSeq: 3 };
  let items = [];
  window.electronAPI = {
    on: (_channel, listener) => { emit = listener; },
    invoke: jest.fn(async (channel) => (
      channel === 'load-favorites' ? data : { version: data.version, items }
    ))
  };
  render(<FavoritesPage />);
  await screen.findByText('收藏的文件夹');
  expect(screen.queryByText('位置已失效')).not.toBeInTheDocument();
  await act(async () => {
    data = { ...data, version: 2, broadcastSeq: 4 };
    items = [{ collection: 'folders', id: 'f1', status: 'missing' }];
    emit(data);
  });
  expect(await screen.findByText('位置已失效')).toBeVisible();
});

test('收藏单图框选可复制而不能批量丢废纸篓，关大图后只复制最后看过的图', async () => {
  window.localStorage.clear();
  installMock();
  const images = Array.from({ length: 3 }, (_, index) => ({
    id: `box-${index}`, path: `/box/${index}.jpg`, name: `box-${index}.jpg`, addedAt: 3 - index
  }));
  const invoke = window.electronAPI.invoke;
  invoke.mockImplementation(async (channel, paths) => {
    if (channel === 'load-favorites') return { ...DATA, images };
    if (channel === 'copy-images-to-clipboard') return { success: true, count: paths.length };
    return { success: true };
  });
  const spies = [
    jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(500),
    jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500),
    jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0 })
  ];
  try {
    render(<FavoritesPage />);
    fireEvent.click(await screen.findByRole('button', { name: '单张图片 3' }));
    const grid = screen.getByLabelText('文件网格');
    const pointer = (target, type, x, y) => fireEvent(target, new MouseEvent(type, {
      bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0
    }));
    pointer(grid, 'pointerdown', 3, 10);
    pointer(window, 'pointermove', 490, 210);
    pointer(window, 'pointerup', 490, 210);
    expect(screen.getByText('已选 2 张')).toBeInTheDocument();
    fireEvent.copy(grid);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('copy-images-to-clipboard', images.slice(0, 2).map(image => image.path)));
    fireEvent.keyDown(grid, { key: 'Delete' });
    expect(invoke).not.toHaveBeenCalledWith('trash-image', expect.anything());

    // A new pointer gesture ends the drag's synthetic-click suppression.
    pointer(grid, 'pointerdown', 3, 10);
    pointer(window, 'pointerup', 3, 10);
    screen.getByRole('combobox', { name: '排序' }).focus();
    fireEvent.click(screen.getByText('box-0.jpg'));
    const viewer = await screen.findByRole('dialog', { name: '大图查看器' });
    fireEvent.keyDown(viewer, { key: 'ArrowRight' });
    fireEvent.keyDown(viewer, { key: 'ArrowRight' });
    expect(within(viewer).getByAltText('box-2.jpg')).toBeInTheDocument();
    fireEvent.contextMenu(viewer);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(grid).toHaveFocus();
    expect(grid.querySelector('.grid-card.selected')).toHaveAttribute('data-key', 'box-2');
    expect(grid.querySelectorAll('.grid-card.selected')).toHaveLength(1);
    fireEvent.copy(grid);
    await waitFor(() => expect(invoke).toHaveBeenLastCalledWith('copy-images-to-clipboard', [images[2].path]));
  } finally {
    spies.forEach(spy => spy.mockRestore());
  }
});
