import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import CosSetListPage from '../../src/ui/features/cos/CosSetListPage';
import CosSetAlbumPage from '../../src/ui/features/cos/CosSetAlbumPage';
import { PagePreferencesContext } from '../../src/ui/hooks/useScrollMemory';

const SET = {
  id: 's1',
  displayName: '流萤（作品A）',
  works: ['作品A'],
  imageCount: 8,
  coverMediaId: null,
  favoriteTargets: [{ path: '/300/流萤（作品A）', online: true, previewImagePath: '/300/流萤（作品A）/001.jpg' }]
};

const IMAGE = {
  path: '/300/流萤（作品A）/001.jpg',
  name: '001.jpg',
  size: 844800,
  lastModified: new Date(2022, 11, 7)
};

function installMock(handler) {
  const calls = [];
  window.electronAPI = {
    platform: 'darwin',
    invoke: jest.fn(async (channel, ...args) => {
      calls.push([channel, ...args]);
      return handler(channel, ...args);
    })
  };
  if (!window.ResizeObserver) {
    window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  }
  return { calls };
}

function base(channel) {
  if (channel === 'load-favorites') return { folders: [], albums: [], images: [] };
  if (channel === 'save-favorites') return { success: true };
  if (channel === 'cos-show-set-in-folder') return { success: true };
  if (channel === 'get-thumbnail') return null;
  return { ok: true, data: {} };
}

describe('Cos 页头与操作（S2/S3）', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  test('隐藏自拍在分类与最近添加之间同步，空态可恢复并记住开关', async () => {
    const capture = jest.fn();
    window.addEventListener('pav:capture-scroll', capture);
    try {
      const { calls } = installMock((channel, options) => {
        if (channel === 'cos-get-status') return { roots: [{ id: 'test', status: 'online' }] };
        if (channel === 'cos-list-sets') {
          return options.hideSelfies ? { items: [], total: 0 } : { items: [SET], total: 1 };
        }
        return base(channel);
      });
      const first = render(<CosSetListPage viewKind="styles" entity={{ id: 'style:bunny', name: '兔女郎' }} />);
      render(<CosSetListPage recentOnly />);
      const toggle = within(first.container).getByRole('button', { name: '隐藏自拍' });
      expect(toggle).toHaveAttribute('aria-pressed', 'false');
      await waitFor(() => expect(calls).toContainEqual(['cos-list-sets', expect.objectContaining({ styleId: 'style:bunny' })]));

      fireEvent.click(toggle);
      expect(capture).toHaveBeenCalledTimes(1);
      expect(window.localStorage.getItem('pav.cos.hideSelfies.v1')).toBe('1');
      for (const button of screen.getAllByRole('button', { name: '隐藏自拍' })) {
        expect(button).toHaveAttribute('aria-pressed', 'true');
      }
      await waitFor(() => expect(screen.getAllByText('此处仅有已隐藏的自拍')).toHaveLength(2));
      expect(calls).toContainEqual(['cos-list-sets', expect.objectContaining({ styleId: 'style:bunny', hideSelfies: true })]);
      expect(calls).toContainEqual(['cos-list-sets', expect.objectContaining({ viewKind: 'recent', hideSelfies: true })]);

      first.unmount();
      const reopened = render(<CosSetListPage viewKind="works" entity={{ id: 'work:作品A', name: '作品A' }} />);
      expect(within(reopened.container).getByRole('button', { name: '隐藏自拍' })).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(await within(reopened.container).findByRole('button', { name: '显示自拍' }));
      await waitFor(() => {
        const workCalls = calls.filter(([channel, options]) => channel === 'cos-list-sets' && options.workId === 'work:作品A');
        expect(workCalls.at(-1)?.[1]).toEqual(expect.objectContaining({ workId: 'work:作品A' }));
        expect(workCalls.at(-1)[1]).not.toHaveProperty('hideSelfies');
      });
      expect(window.localStorage.getItem('pav.cos.hideSelfies.v1')).toBe('0');
    } finally {
      window.removeEventListener('pav:capture-scroll', capture);
    }
  });

  test('全部作品是顶层，最近添加在原排序区，图库管理不占额外层级', async () => {
    installMock((channel) => {
      if (channel === 'cos-list-sets') return { items: [SET], total: 1 };
      return base(channel);
    });
    const onNavigate = jest.fn();
    render(<CosSetListPage viewKind="all" onOpenSet={jest.fn()} onNavigate={onNavigate} />);

    await screen.findByText('流萤');
    expect(screen.queryByRole('button', { name: 'Cos 图库' })).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '排序' })).toBeInTheDocument();
    expect(screen.getByRole('slider', { name: '缩略图大小' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '设置' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '最近添加' }));
    expect(onNavigate).toHaveBeenCalledWith({ kind: 'cos-sets', viewKind: 'all', recentOnly: true });
  });

  test('作品时间默认降序，切换升序后重开列表仍保留选择', async () => {
    installMock((channel) => {
      if (channel === 'cos-list-sets') return { items: [SET], total: 1 };
      return base(channel);
    });
    const first = render(<CosSetListPage viewKind="all" />);
    await screen.findByText('流萤');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '排序' }), '作品时间');
    expect(window.electronAPI.invoke).toHaveBeenCalledWith('cos-list-sets', expect.objectContaining({
      sortBy: 'mediaDate', sortDirection: 'desc'
    }));

    await userEvent.click(screen.getByRole('button', { name: '降序，点击改为升序' }));
    first.unmount();
    window.electronAPI.invoke.mockClear();
    render(<CosSetListPage viewKind="all" />);
    await screen.findByText('流萤');
    expect(screen.getByRole('combobox', { name: '排序' })).toHaveValue('mediaDate');
    expect(window.electronAPI.invoke).toHaveBeenCalledWith('cos-list-sets', expect.objectContaining({
      sortBy: 'mediaDate', sortDirection: 'asc'
    }));
  });

  test('套图卡给最近 7 天动过的套图加「新」角标（4.8.0）', async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const fresh = {
      ...SET,
      id: 's-fresh',
      displayName: 'G44不会受伤｜紫乃',
      firstIntakeAt: Date.now() - 60 * 60 * 1000
    };
    const old = {
      ...SET,
      id: 's-old',
      displayName: 'G44不会受伤｜真夜子',
      firstIntakeAt: Date.now() - 30 * DAY
    };
    installMock((channel) => {
      if (channel === 'cos-list-sets') return { items: [fresh, old], total: 2 };
      return base(channel);
    });
    const { container } = render(<CosSetListPage viewKind="all" onOpenSet={jest.fn()} />);

    await screen.findByText('G44不会受伤｜紫乃');

    const freshCard = container.querySelector('[data-key="s-fresh"]');
    const oldCard = container.querySelector('[data-key="s-old"]');
    expect(within(freshCard).getByText('新')).toBeInTheDocument();
    expect(oldCard.querySelector('.card-badge')).toBeNull();
  });

  test('套图卡收藏心形写入同一份收藏（按套图目录路径）', async () => {
    const { calls } = installMock((channel) => {
      if (channel === 'cos-list-sets') return { items: [SET], total: 1 };
      return base(channel);
    });
    const { container } = render(<CosSetListPage viewKind="all" onOpenSet={jest.fn()} />);

    await screen.findByText('流萤');
    const card = container.querySelector('.grid-card');
    await userEvent.click(within(card).getByRole('button', { name: '收藏' }));

    await waitFor(() => {
      const save = calls.find(([channel]) => channel === 'save-favorites');
      expect(save).toBeTruthy();
      expect(save[1].albums.map((item) => item.path)).toContain('/300/流萤（作品A）');
    });
  });

  test('右键菜单：打开 / 新标签 / 收藏 / Finder', async () => {
    const { calls } = installMock((channel) => {
      if (channel === 'cos-list-sets') return { items: [SET], total: 1 };
      return base(channel);
    });
    const { container } = render(<CosSetListPage viewKind="all" onOpenSet={jest.fn()} />);

    await screen.findByText('流萤');
    fireEvent.contextMenu(container.querySelector('.grid-card'));

    const menu = await screen.findByRole('menu', { name: '套图菜单' });
    expect(within(menu).getByRole('menuitem', { name: '打开' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: '在新标签页打开' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: '添加到收藏' })).toBeInTheDocument();
    await userEvent.click(within(menu).getByRole('menuitem', { name: '在 Finder 中显示' }));
    await waitFor(() => {
      expect(calls.some(([channel]) => channel === 'cos-show-set-in-folder')).toBe(true);
    });
  });

  test('键盘导航：方向键选中、Enter 打开', async () => {
    installMock((channel) => {
      if (channel === 'cos-list-sets') return { items: [SET], total: 1 };
      return base(channel);
    });
    const onOpenSet = jest.fn();
    const { container } = render(<CosSetListPage viewKind="all" onOpenSet={onOpenSet} />);

    await screen.findByText('流萤');
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => expect(container.querySelector('.grid-card.selected')).toBeTruthy());

    fireEvent.keyDown(window, { key: 'Enter' });
    expect(onOpenSet).toHaveBeenCalledWith(expect.objectContaining({ id: 's1' }), expect.any(Object));
  });

  test('⌘R（pav:refresh）后重新取列表', async () => {
    let listCalls = 0;
    const updates = new Set();
    installMock((channel) => {
      if (channel === 'cos-refresh') {
        for (const listener of [...updates]) listener({ type: 'index-ready', refreshing: false });
      }
      if (channel === 'cos-list-sets') {
        listCalls += 1;
        return { items: [SET], total: 1 };
      }
      return base(channel);
    });
    window.electronAPI.on = (channel, listener) => {
      if (channel !== 'cos-library-updated') return undefined;
      updates.add(listener);
      return () => updates.delete(listener);
    };
    render(<CosSetListPage viewKind="all" onOpenSet={jest.fn()} onSearchChange={jest.fn()} />);
    await screen.findByText('流萤');
    expect(listCalls).toBe(1);

    fireEvent(window, new Event('pav:refresh'));
    await waitFor(() => expect(listCalls).toBe(2));
  });

  test('套图照片页：页头有收藏/完整显示/排序/密度，照片卡收藏与排序参数生效', async () => {
    const { calls } = installMock((channel) => {
      if (channel === 'cos-get-set') return SET;
      if (channel === 'cos-get-set-images') {
        return { images: [IMAGE], totalCount: 1, hasMore: false };
      }
      return base(channel);
    });
    const { container } = render(
      <CosSetAlbumPage setId="s1" setName="流萤（作品A）" options={null} onNavigate={jest.fn()} />
    );

    await screen.findByText('001.jpg');
    expect(screen.getByRole('button', { name: '收藏这个套图' })).toBeInTheDocument();
    const fit = screen.getByRole('button', { name: '完整显示' });
    const cover = container.querySelector('.grid-card-cover');
    expect(fit).toHaveAttribute('title', '完整显示');
    expect(cover).not.toHaveClass('contain');
    await userEvent.click(fit);
    expect(fit).toHaveAttribute('title', '完整显示（点击切换为铺满裁切）');
    expect(cover).toHaveClass('contain');
    expect(screen.getByRole('combobox', { name: '排序' })).toBeInTheDocument();
    expect(screen.getByRole('slider', { name: '缩略图大小' })).toBeInTheDocument();

    await userEvent.click(within(container.querySelector('.grid-card')).getByRole('button', { name: '收藏' }));
    await waitFor(() => {
      const save = calls.find(([channel]) => channel === 'save-favorites');
      expect(save[1].images.map((item) => item.path)).toContain(IMAGE.path);
    });

    fireEvent.change(screen.getByRole('combobox', { name: '排序' }), { target: { value: 'size' } });
    await waitFor(() => {
      const last = calls.filter(([channel]) => channel === 'cos-get-set-images').pop();
      expect(last[2].sortBy).toBe('size');
    });
  });

  test('套图照片页 ←/→ 切上一套/下一套，↑↓ 仍移动选中（4.5.1）', async () => {
    const { calls } = installMock((channel, arg) => {
      if (channel === 'cos-get-set') {
        if (arg === 's2') return { ...SET, id: 's2', displayName: '流萤·第二套' };
        return SET;
      }
      if (channel === 'cos-get-set-images') {
        return { images: [IMAGE], totalCount: 1, hasMore: false };
      }
      if (channel === 'cos-list-set-ids') return ['s1', 's2'];
      return base(channel);
    });
    const onNavigateSet = jest.fn();
    const { container } = render(
      <CosSetAlbumPage
        setId="s1"
        setName="流萤（作品A）"
        options={{ sortBy: 'name' }}
        onNavigateSet={onNavigateSet}
        onNavigate={jest.fn()}
      />
    );

    await screen.findByText('001.jpg');
    await waitFor(() => {
      expect(calls.some(([channel]) => channel === 'cos-list-set-ids')).toBe(true);
    });

    fireEvent.keyDown(window, { key: 'ArrowRight', altKey: true });
    await waitFor(() => {
      expect(onNavigateSet).toHaveBeenCalledWith(expect.objectContaining({ setId: 's2' }));
    });

    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await waitFor(() => expect(container.querySelector('.grid-card.selected')).toBeTruthy());
  });
});

test('人物页默认入库时间降序，且保留置顶', async () => {
  window.localStorage.clear();
  const onOpenSet = jest.fn();
  installMock((channel) => {
    if (channel === 'cos-get-person-state') return { likedIds: ['person:a'] };
    if (channel === 'cos-list-sets') return { items: [{ ...SET, sourceOrder: 10 }], total: 1, orderInfo: { sequenceId: 'web', sources: [{ id: 'web', label: '来源A', count: 1 }], knownCount: 1, unknownCount: 0, globalUnknownCount: 0, revision: 'r1' } };
    return base(channel);
  });
  render(<CosSetListPage viewKind="cosers" entity={{ id: 'person:a', name: 'A' }} onOpenSet={onOpenSet} />);
  await screen.findByText('流萤');
  const sort = screen.getByRole('combobox', { name: '排序' });
  expect(sort).toHaveValue('intakeAt');
  expect(Array.from(sort.options, option => option.text)).toEqual(['入库时间', '作品时间', '名称', '图片', '修改日期']);
  expect(screen.queryByLabelText('编号来源')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '降序，点击改为升序' })).toBeVisible();
  expect(screen.getByRole('button', { name: '已置顶' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByText('流萤'));
  expect(onOpenSet.mock.calls[0][1]).toEqual({ coserId: 'person:a', sortBy: 'intakeAt', sortDirection: 'desc' });
});

test('具名署名页类型筛选先捕获滚动，重置选区，搜索和重进页面时仍记住类型', async () => {
  window.localStorage.clear();
  const preferences = { onChange: jest.fn() };
  const onOpenSet = jest.fn();
  const { calls } = installMock((channel, options) => {
    if (channel !== 'cos-list-sets') return base(channel);
    const items = options.type === '原创写真'
      ? [{ id: 'original', displayName: '摄影主题' }]
      : [{ id: 'cos', displayName: '角色主题' }, { id: 'original', displayName: '摄影主题' }];
    return { items, total: items.length };
  });
  const page = (searchQuery = '') => (
    <PagePreferencesContext.Provider value={preferences}>
      <CosSetListPage viewKind="cosers" entity={{ id: 'person:a', name: 'A' }}
        searchQuery={searchQuery} onOpenSet={onOpenSet} />
    </PagePreferencesContext.Provider>
  );
  const view = render(page());
  await screen.findByText('角色主题');
  const group = () => within(screen.getByRole('group', { name: '套图类型' }));
  expect(group().getAllByRole('button').map(button => button.textContent))
    .toEqual(['全部', '角色Cos', '原创写真', '写真合集']);
  expect(group().getByRole('button', { name: '全部', pressed: true })).toBeVisible();
  expect(calls.find(([channel]) => channel === 'cos-list-sets')[1]).not.toHaveProperty('type');

  fireEvent.keyDown(window, { key: 'End' });
  expect(screen.getByText('摄影主题').closest('.grid-card')).toHaveClass('selected');
  const capture = jest.fn(() => expect(preferences.type).toBeUndefined());
  window.addEventListener('pav:capture-scroll', capture, { once: true });
  fireEvent.click(group().getByRole('button', { name: '原创写真' }));
  expect(capture).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(screen.queryByText('角色主题')).not.toBeInTheDocument());
  expect((await screen.findByText('摄影主题')).closest('.grid-card')).not.toHaveClass('selected');
  view.rerender(page('主题'));
  await waitFor(() => expect(calls).toContainEqual(['cos-list-sets',
    expect.objectContaining({ type: '原创写真', query: '主题', coserId: 'person:a' })]));
  fireEvent.click(await screen.findByText('摄影主题'));
  expect(onOpenSet).toHaveBeenCalledWith(expect.objectContaining({ id: 'original' }),
    expect.objectContaining({ type: '原创写真', query: '主题' }));

  view.unmount();
  render(page());
  expect(group().getByRole('button', { name: '原创写真', pressed: true })).toBeVisible();
  fireEvent.click(group().getByRole('button', { name: '全部' }));
  await screen.findByText('角色主题');
  expect(calls.filter(([channel]) => channel === 'cos-list-sets').at(-1)[1]).not.toHaveProperty('type');
});

test.each([
  ['all', undefined], ['characters', { id: 'character:A' }],
  ['cosers', { id: 'coser:__singletons__' }], ['cosers', { id: 'coser:__unknown__' }]
])('%s 非具名署名列表不显示类型按钮', async (viewKind, entity) => {
  installMock(channel => channel === 'cos-list-sets'
    ? { items: [{ id: 's1', displayName: '样例标题' }], total: 1 } : base(channel));
  render(<CosSetListPage viewKind={viewKind} entity={entity} />);
  await screen.findByText('样例标题');
  expect(screen.queryByRole('group', { name: '套图类型' })).not.toBeInTheDocument();
});

test.each([
  ['all', undefined, {}],
  ['characters', { id: 'character:firefly', name: '流萤角色' }, { characterId: 'character:firefly' }]
])('%s 默认名称升序，主动选择入库时间时默认降序', async (viewKind, entity, filter) => {
  window.localStorage.clear();
  const { calls } = installMock(channel => channel === 'cos-list-sets' ? { items: [SET], total: 1 } : base(channel));
  render(<CosSetListPage viewKind={viewKind} entity={entity} />);
  await screen.findByText('流萤');
  const sort = screen.getByRole('combobox', { name: '排序' });
  expect(sort).toHaveValue('name');
  const page = { ...filter, offset: 0, limit: 60 };
  expect(calls.filter(([channel]) => channel === 'cos-list-sets')).toEqual([
    ['cos-list-sets', { ...page, sortBy: 'name', sortDirection: 'asc' }]
  ]);

  fireEvent.change(sort, { target: { value: 'intakeAt' } });
  expect(screen.getByRole('button', { name: '降序，点击改为升序' })).toBeVisible();
  await waitFor(() => expect(calls.filter(([channel]) => channel === 'cos-list-sets')).toHaveLength(2));
  expect(calls.filter(([channel]) => channel === 'cos-list-sets')[1]).toEqual([
    'cos-list-sets', { ...page, sortBy: 'intakeAt', sortDirection: 'desc' }
  ]);
  await screen.findByText('流萤');
});

test.each(['person:a', 'coser:A'])('人物页忽略 localStorage 中 %s 的旧来源排序', async id => {
  window.localStorage.clear();
  window.localStorage.setItem(`pav.cos.sort.v1:sets:cosers:${id}`, JSON.stringify({ field: 'sourceOrder', direction: 'desc' }));
  window.localStorage.setItem('pav.cos.source.v1:person:a', 'web');
  const { calls } = installMock(channel => channel === 'cos-list-sets' ? { items: [SET], total: 1 } : base(channel));
  render(<CosSetListPage viewKind="cosers" entity={{ id: 'person:a', name: 'A' }} />);
  await screen.findByText('流萤');
  const queries = calls.filter(([channel]) => channel === 'cos-list-sets');
  expect(queries).toEqual([['cos-list-sets', {
    sortBy: 'intakeAt', sortDirection: 'desc', coserId: 'person:a', offset: 0, limit: 60
  }]]);
});

test('稳定人物ID接入后保留旧署名页明确保存的排序', async () => {
  window.localStorage.clear(); window.localStorage.setItem('pav.cos.sort.v1:sets:cosers:coser:A', JSON.stringify({ field: 'imageCount', direction: 'desc' }));
  installMock(channel => channel === 'cos-list-sets' ? { items: [SET], total: 1 } : channel === 'cos-get-person-state' ? { likedIds: [] } : base(channel));
  render(<CosSetListPage viewKind="cosers" entity={{ id: 'person:a', name: 'A' }} />);
  await screen.findByText('流萤');
  expect(screen.getByRole('combobox', { name: '排序' })).toHaveValue('imageCount');
});

test('旧标签保存的coser名称ID仍使用同一稳定人物喜欢状态', async () => {
  window.localStorage.clear();
  const { calls } = installMock((channel) => {
    if (channel === 'cos-get-person-state' || channel === 'cos-set-person-liked') return { likedIds: ['person:a'], personIds: { 'coser:A': 'person:a' } };
    if (channel === 'cos-list-sets') return { items: [SET], total: 1 };
    return base(channel);
  });
  render(<CosSetListPage viewKind="cosers" entity={{ id: 'coser:A', name: 'A' }} />);
  fireEvent.click(await screen.findByRole('button', { name: '已置顶' }));
  await waitFor(() => expect(calls.some(([c, id, liked]) => c === 'cos-set-person-liked' && id === 'person:a' && liked === false)).toBe(true));
});
