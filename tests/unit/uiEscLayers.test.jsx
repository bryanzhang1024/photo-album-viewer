import React from 'react';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import App from '../../src/ui/App';
import { openSidebarLibrary, useWideSidebar } from '../helpers/sidebarLibrary';

useWideSidebar();

const SOURCE_A = { sourceId: 'src_a', label: 'A-库', rootPath: '/A' };

const IMAGE = { name: 'b.jpg', relativePath: 'b.jpg', size: 1024, mtimeMs: 2 };
const CHILD_FOLDER = {
  name: 'a-文件夹',
  ref: { sourceId: 'src_a', relativePath: 'a-文件夹' },
  status: 'ok',
  facts: { directMediaCount: 0, childDirectoryCount: 0 },
  mtimeMs: 1,
  approximate: { coverSamples: [] }
};

const COS_SET = {
  id: 's1',
  displayName: '流萤（作品A）',
  originalName: '流萤（作品A）',
  imageCount: 8,
  coverMediaId: null,
  works: ['作品A'],
  type: '',
  favoriteTargets: [{
    path: '/300/流萤（作品A）',
    online: true,
    previewImagePath: '/300/流萤（作品A）/001.jpg'
  }]
};
const COS_CHARACTER = { id: 'c1', name: '流萤', setCount: 1, coverMediaId: null };
const COS_IMAGE = {
  path: '/300/流萤（作品A）/001.jpg',
  name: '001.jpg',
  size: 844800,
  lastModified: new Date(2022, 11, 7)
};

function snapshot(relativePath, { children = [], directMedia = [] } = {}) {
  return {
    locator: {
      sourceId: 'src_a',
      relativePath,
      absolutePath: relativePath ? `/A/${relativePath}` : '/A'
    },
    facts: { childDirectoryCount: children.length, directMediaCount: directMedia.length },
    children,
    directMedia,
    approximate: { coverSamples: [] }
  };
}

const ROOT = snapshot('', { children: [CHILD_FOLDER] });
const CHILD = snapshot('a-文件夹', { directMedia: [IMAGE] });

function install() {
  window.electronAPI = {
    platform: 'darwin',
    invoke: jest.fn(async (channel, payload) => {
      if (channel === 'load-source-roots-v1') return { ok: true, data: { sources: [SOURCE_A] } };
      if (channel === 'get-directory-level-v1') {
        const relativePath = payload?.ref?.relativePath || '';
        return { ok: true, data: relativePath === 'a-文件夹' ? CHILD : ROOT };
      }
      if (channel === 'watch-directory-v1') return { ok: true };
      if (channel === 'list-directory-files-v1') return { success: true, files: [] };
      if (channel === 'load-favorites') return { folders: [], albums: [], images: [] };
      if (channel === 'save-favorites') return { success: true };
      if (channel === 'cos-get-status') {
        return {
          state: 'ready',
          roots: [],
          summary: { setCount: 1, imageCount: 8, characterCount: 1, coserCount: 0 }
        };
      }
      if (channel === 'cos-list-sets') return { items: [COS_SET], total: 1 };
      if (channel === 'cos-list-characters') return { items: [COS_CHARACTER], total: 1 };
      if (channel === 'cos-list-cosers') return { items: [], total: 0 };
      if (channel === 'cos-get-set') return COS_SET;
      if (channel === 'cos-get-set-images') {
        return { images: [COS_IMAGE], totalCount: 1, hasMore: false };
      }
      if (channel === 'cos-list-set-ids') return ['s1'];
      if (channel === 'cos-list-random-set-ids') return ['s1'];
      if (channel === 'cos-get-media-thumbnail') return '';
      return { ok: true, data: {} };
    })
  };
  if (!window.ResizeObserver) {
    window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  }
}

async function renderApp() {
  const view = render(<App />);
  openSidebarLibrary();
  await screen.findByRole('tablist');
  return view;
}

const breadcrumbText = () => screen.queryByRole('navigation', { name: '面包屑' })?.textContent || '';
const rootsPage = () => document.querySelector('.roots-body');
const firstGridCard = () => document.querySelector('.grid-card');
const sidebar = () => within(screen.getByLabelText('侧栏'));

/** 从侧栏进入来源根：4.6.0 起「文件夹」页不再列来源，入口在侧栏。 */
async function enterSourceRoot() {
  const label = await waitFor(() => {
    const node = sidebar().getByText('A-库');
    expect(node).toBeTruthy();
    return node;
  });
  await userEvent.click(label.closest('button'));
  await waitFor(() => expect(breadcrumbText()).toContain('A-库'));
}

async function enterChildFolder() {
  await enterSourceRoot();

  fireEvent.click(await waitFor(() => {
    const card = firstGridCard();
    expect(card).toBeTruthy();
    return card;
  }));
  await waitFor(() => expect(breadcrumbText()).toContain('a-文件夹'));
}

describe('App · Esc 分层（按页面层级，B 方案）', () => {
  beforeEach(() => {
    window.innerWidth = 1440;
    window.localStorage.clear();
    window.sessionStorage.clear();
    install();
  });

  test('顶层页 Esc 无动作', async () => {
    await renderApp();
    await waitFor(() => expect(rootsPage()).toBeTruthy());

    await userEvent.keyboard('{Escape}');

    expect(rootsPage()).toBeTruthy();
  });

  test('文件夹页按层级逐层退：子目录 → 来源根 → 文件夹页', async () => {
    await renderApp();
    await enterChildFolder();

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(breadcrumbText()).toContain('A-库'));
    expect(breadcrumbText()).not.toContain('a-文件夹');

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(rootsPage()).toBeTruthy());
  });

  test('选中项不再挡住退层：Esc 直接回上一层（选中随换页消失）', async () => {
    await renderApp();
    await enterChildFolder();

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(breadcrumbText()).toContain('A-库'));
    await waitFor(() => expect(firstGridCard()).toBeTruthy());

    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await waitFor(() => expect(document.querySelector('.grid-card.selected')).toBeTruthy());

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(rootsPage()).toBeTruthy());
  });

  test('搜索框有字时 Esc 保留词并失焦，再按一次才退层', async () => {
    await renderApp();
    await enterSourceRoot();
    await waitFor(() => expect(firstGridCard()).toBeTruthy());

    const input = screen.getByRole('searchbox', { name: '搜索这个文件夹' });
    await userEvent.click(input);
    await userEvent.type(input, '流萤');
    expect(input).toHaveValue('流萤');
    await screen.findByText('没有找到「流萤」。');

    await userEvent.keyboard('{Escape}');
    expect(input).toHaveValue('流萤');
    expect(breadcrumbText()).toContain('A-库');
    expect(document.activeElement).not.toBe(input);

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(rootsPage()).toBeTruthy());
  });

  test('查看器打开时 Esc 只关查看器，不会同时退一层', async () => {
    await renderApp();
    await enterChildFolder();

    fireEvent.click(await waitFor(() => {
      const card = firstGridCard();
      expect(card).toBeTruthy();
      return card;
    }));
    await screen.findByRole('dialog', { name: '大图查看器' });

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(breadcrumbText()).toContain('a-文件夹');
  });

  test('菜单打开时 Esc 只关菜单，不导航', async () => {
    await renderApp();
    await enterChildFolder();

    fireEvent.contextMenu(screen.getAllByRole('tab')[0]);
    await screen.findByRole('menu', { name: '标签页菜单' });

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    expect(breadcrumbText()).toContain('a-文件夹');
    expect(screen.getAllByRole('tab')).toHaveLength(1);
  });

  test('Cos 链路逐层退：照片 → 角色套图列表 → 按角色；⌘↑ 同去向', async () => {
    await renderApp();

    await userEvent.click(sidebar().getByRole('button', { name: '按角色' }));
    await waitFor(() => expect(breadcrumbText()).toContain('按角色'));
    await waitFor(() => expect(firstGridCard()).toBeTruthy());

    fireEvent.click(firstGridCard());
    await waitFor(() => expect(breadcrumbText()).toContain('流萤'));
    expect(breadcrumbText()).not.toContain('流萤（作品A）');

    fireEvent.click(await waitFor(() => {
      const card = firstGridCard();
      expect(card).toBeTruthy();
      return card;
    }));
    await waitFor(() => expect(breadcrumbText()).toContain('流萤（作品A）'));

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(breadcrumbText()).toContain('流萤'));
    expect(breadcrumbText()).not.toContain('流萤（作品A）');

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(breadcrumbText()).toContain('按角色'));
    expect(breadcrumbText()).not.toContain('流萤');

    // 按角色已是顶层，再退不进入隐藏页面。
    await userEvent.keyboard('{Escape}');
    expect(breadcrumbText()).toBe('按角色');

    // 全部作品入口：进入套图照片页后 ⌘↑ 与 Esc 同一父级。
    await userEvent.click(sidebar().getByRole('button', { name: '全部作品' }));
    await waitFor(() => expect(breadcrumbText()).toContain('全部作品'));
    fireEvent.click(await waitFor(() => {
      const card = firstGridCard();
      expect(card).toBeTruthy();
      return card;
    }));
    await waitFor(() => expect(breadcrumbText()).toContain('流萤（作品A）'));

    await userEvent.keyboard('{Meta>}{ArrowUp}{/Meta}');
    await waitFor(() => expect(breadcrumbText()).toContain('全部作品'));
    expect(breadcrumbText()).not.toContain('流萤（作品A）');
  });

  test('全部作品入口的套图照片页面包屑补「全部作品」一段，与 Esc 父级一致', async () => {
    await renderApp();

    await userEvent.click(sidebar().getByRole('button', { name: '全部作品' }));
    await waitFor(() => expect(breadcrumbText()).toContain('全部作品'));

    fireEvent.click(await waitFor(() => {
      const card = firstGridCard();
      expect(card).toBeTruthy();
      return card;
    }));
    await waitFor(() => expect(breadcrumbText()).toContain('流萤（作品A）'));
    expect(breadcrumbText()).toContain('全部作品');

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(breadcrumbText()).toContain('全部作品'));
    expect(breadcrumbText()).not.toContain('流萤（作品A）');
  });
});


test('画布上按 Esc 直接回父级并复用已有历史项', async () => {
  window.innerWidth = 1440;
  window.localStorage.clear();
  window.sessionStorage.clear();
  install();
  await renderApp();
  await enterChildFolder();
  const input = screen.getByPlaceholderText('搜索这个文件夹');
  await userEvent.type(input, 'b.jpg');
  input.blur();
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(breadcrumbText()).not.toContain('a-文件夹');
  fireEvent.keyDown(document.body, { key: '[', metaKey: true });
  expect(rootsPage()).toBeTruthy();
});


test('从收藏进入 Cos 后 Esc 回到收藏，而不是全部作品', async () => {
  window.innerWidth = 1440;
  window.localStorage.clear();
  window.sessionStorage.clear();
  install();
  const original = window.electronAPI.invoke.getMockImplementation();
  window.electronAPI.invoke.mockImplementation((channel, payload) => {
    if (channel === 'load-favorites') return Promise.resolve({
      folders: [], images: [], albums: [{ id: 'favorite-set', path: '/300/set', name: '收藏套图', cosSetId: 's1' }]
    });
    if (channel === 'open-favorite-folder') return Promise.resolve({ kind: 'cos-set', setId: 's1' });
    return original(channel, payload);
  });
  await renderApp();
  await userEvent.click(sidebar().getByRole('button', { name: '我的收藏' }));
  await userEvent.click(await screen.findByText('收藏套图'));
  await screen.findByText('001.jpg');
  expect(breadcrumbText()).toContain('我的收藏');
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(await screen.findByText('收藏套图')).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: '我的收藏' })).toBeInTheDocument();
});

test('恢复旧会话时，未记录入口的收藏 Cos 套图仍回收藏', async () => {
  window.innerWidth = 1440;
  window.localStorage.clear();
  window.sessionStorage.clear();
  install();
  window.localStorage.setItem('pav.tabs.v1', JSON.stringify({
    activeIndex: 0,
    tabs: [{
      history: [{ kind: 'favorites' }, { kind: 'cos-set', setId: 's1', name: '旧会话套图', options: {} }],
      historyIndex: 1
    }]
  }));
  await renderApp();
  await screen.findByText('001.jpg');
  expect(breadcrumbText()).toContain('我的收藏');
  fireEvent.keyDown(document.body, { key: 'ArrowUp', metaKey: true });
  expect(screen.getByRole('tab', { name: '我的收藏' })).toBeInTheDocument();
});

function installMixedFavorites() {
  install();
  const original = window.electronAPI.invoke.getMockImplementation();
  const favorites = {
    folders: [{ id: 'folder', path: '/A/a-文件夹', name: '收藏文件夹', addedAt: 20 }],
    albums: [{ id: 'cos', path: '/300/set', name: '收藏套图', cosSetId: 's1', addedAt: 10 }],
    images: []
  };
  const target = { kind: 'folder', source: SOURCE_A, relativePath: 'a-文件夹' };
  window.electronAPI.invoke.mockImplementation(async (channel, payload) => {
    if (channel === 'load-favorites') return favorites;
    if (channel === 'open-favorite-folder') return payload.id === 'folder' ? target : { kind: 'cos-set', setId: 's1' };
    return original(channel, payload);
  });
  return target;
}

test('收藏队列跨普通目录和 Cos，退层回收藏，原位置打开退出收藏语境', async () => {
  localStorage.clear();
  installMixedFavorites();
  await renderApp();
  fireEvent.click(sidebar().getByRole('button', { name: '我的收藏' }));
  fireEvent.click(await screen.findByText('收藏文件夹'));
  await screen.findByText('b.jpg');
  expect(breadcrumbText()).toMatch(/^我的收藏.*a-文件夹/);
  fireEvent.keyDown(window, { key: 'd' });
  await screen.findByText('001.jpg');
  expect(breadcrumbText()).toMatch(/^我的收藏/);
  fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
  await screen.findByText('b.jpg');
  fireEvent.keyDown(window, { key: 'Escape' });
  fireEvent.click(await screen.findByText('收藏文件夹'));
  fireEvent.click(await screen.findByRole('button', { name: '在原位置打开' }));
  expect(breadcrumbText()).toMatch(/^文件夹.*A-库/);
});

test.each(['page', 'tab'])('等待收藏解析时切换 %s，迟到结果不改变当前页', async (destination) => {
  localStorage.clear();
  const target = installMixedFavorites();
  const api = window.electronAPI.invoke;
  const original = api.getMockImplementation();
  let finish;
  api.mockImplementation((channel, ...args) => channel === 'open-favorite-folder'
    ? new Promise(resolve => { finish = resolve; }) : original(channel, ...args));
  await renderApp();
  fireEvent.click(sidebar().getByRole('button', { name: '我的收藏' }));
  fireEvent.click(await screen.findByText('收藏文件夹'));
  if (destination === 'tab') fireEvent.click(screen.getByRole('button', { name: '新建标签页' }));
  else fireEvent.click(sidebar().getByRole('button', { name: '文件夹' }));
  await act(async () => finish(target));
  expect(screen.queryByText('b.jpg')).not.toBeInTheDocument();
  expect(screen.getByRole('tab', { selected: true })).not.toHaveTextContent('a-文件夹');
});

test('最近添加可沿原来的顺序翻套，⌘↑ 回全部作品的最近添加', async () => {
  localStorage.clear();
  install();
  const api = window.electronAPI.invoke;
  const original = api.getMockImplementation();
  const second = { ...COS_SET, id: 's2', displayName: '第二套' };
  api.mockImplementation(async (channel, payload, ...rest) => {
    if (channel === 'cos-list-sets') return { items: [COS_SET, second], total: 2 };
    if (channel === 'cos-list-set-ids' && payload?.viewKind === 'recent') return ['s1', 's2'];
    if (channel === 'cos-get-set' && payload === 's2') return second;
    return original(channel, payload, ...rest);
  });
  await renderApp();
  fireEvent.click(sidebar().getByRole('button', { name: '全部作品' }));
  fireEvent.click(screen.getByRole('button', { name: '最近添加' }));
  fireEvent.click(await screen.findByText('流萤', { exact: true }));
  await screen.findByText('001.jpg');
  expect(breadcrumbText()).toContain('最近添加');
  fireEvent.keyDown(window, { key: 'd' });
  await waitFor(() => expect(breadcrumbText()).toContain('第二套'));
  fireEvent.keyDown(window, { key: 'ArrowUp', metaKey: true });
  await screen.findByRole('button', { name: '最近添加', pressed: true });
});

test('设置隐藏收藏和 Cos 网格里的照片文件名', async () => {
  localStorage.clear();
  localStorage.setItem('photoViewerSettings', JSON.stringify({ showFilename: false }));
  installMixedFavorites();
  const api = window.electronAPI.invoke;
  const original = api.getMockImplementation();
  api.mockImplementation(async (channel, ...args) => channel === 'load-favorites'
    ? { albums: [{ id: 'cos', path: '/300/set', name: '收藏套图', cosSetId: 's1' }],
      images: [{ id: 'photo', name: 'favorite.jpg', path: '/A/favorite.jpg' }] }
    : original(channel, ...args));
  await renderApp();
  fireEvent.click(sidebar().getByRole('button', { name: '我的收藏' }));
  fireEvent.click(await screen.findByRole('button', { name: '单张图片 1' }));
  await waitFor(() => expect(document.querySelector('.grid-card')).toBeTruthy());
  expect(screen.queryByText('favorite.jpg')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '相册与套图 1' }));
  fireEvent.click(await screen.findByText('收藏套图'));
  await waitFor(() => expect(breadcrumbText()).toContain('我的收藏'));
  await waitFor(() => expect(document.querySelector('.grid-card')).toBeTruthy());
  expect(screen.queryByText('001.jpg')).not.toBeInTheDocument();
});

test('修复正在提交时，⌘W 和菜单关闭不关闭标签或窗口，完成后保留撤销', async () => {
  localStorage.clear();
  install();
  const api = window.electronAPI;
  let sendCommand;
  api.on = (channel, handler) => { if (channel === 'menu-command') sendCommand = handler; };
  const original = api.invoke.getMockImplementation();
  const data = { folders: [{ id: 'folder', path: '/A/lost', name: '失效收藏' }], albums: [], images: [] };
  const missing = { collection: 'folders', id: 'folder', status: 'missing', oldPath: '/A/lost' };
  let finish;
  api.invoke.mockImplementation(async (channel, ...args) => {
    if (channel === 'load-favorites') return data;
    if (channel === 'inspect-favorites') return { items: [missing] };
    if (channel === 'plan-favorite-repair') return {
      planId: 'repair', items: [{ ...missing, status: 'verified', candidates: [{ id: 'target', path: '/A/new', verified: true }] }]
    };
    if (channel === 'commit-favorite-repair') return new Promise(resolve => { finish = resolve; });
    return original(channel, ...args);
  });
  localStorage.setItem('pav.tabs.v1', JSON.stringify({
    tabs: [{ history: [{ kind: 'roots' }] }, { history: [{ kind: 'favorites' }] }], activeIndex: 1
  }));
  const close = jest.spyOn(window, 'close').mockImplementation(() => {});
  try {
    await renderApp();
    fireEvent.click(await screen.findByRole('button', { name: '修复 1 项失效' }));
    fireEvent.click(await screen.findByRole('button', { name: '应用 1 项修复' }));
    fireEvent.keyDown(window, { key: 'w', metaKey: true });
    act(() => sendCommand({ command: 'close-tab' }));
    act(() => sendCommand({ command: 'close-window' }));
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(close).not.toHaveBeenCalled();
    await act(async () => finish({ success: true, data, batchId: 'batch', appliedCount: 1 }));
    expect(await screen.findByRole('button', { name: '撤销本次修复' })).toBeVisible();
  } finally { close.mockRestore(); }
});

test('等候 Cos 翻套信息时离开并返回，旧结果仍不会覆盖当前历史条目', async () => {
  localStorage.clear();
  localStorage.setItem('pav.tabs.v1', JSON.stringify({ tabs: [{ history: [
    { kind: 'cos-home' },
    { kind: 'cos-set', name: COS_SET.displayName, setId: 's1', origin: { viewKind: 'recent', setIds: ['s1', 's2'] } }
  ], historyIndex: 1 }] }));
  install();
  const api = window.electronAPI.invoke;
  const original = api.getMockImplementation();
  let finish;
  api.mockImplementation((channel, payload, ...args) => {
    if (channel === 'cos-list-set-ids' && payload?.viewKind === 'recent') return Promise.resolve(['s1', 's2']);
    if (channel === 'cos-get-set' && payload === 's2') return new Promise(resolve => { finish = resolve; });
    return original(channel, payload, ...args);
  });
  await renderApp();
  await screen.findByText('001.jpg');
  fireEvent.keyDown(window, { key: 'd' });
  await waitFor(() => expect(finish).toBeDefined());
  fireEvent.keyDown(window, { key: '[', metaKey: true });
  await screen.findByRole('button', { name: '最近添加', pressed: false });
  fireEvent.keyDown(window, { key: ']', metaKey: true });
  await screen.findByText('001.jpg');
  await act(async () => finish({ displayName: '迟到套图' }));
  expect(breadcrumbText()).toContain(COS_SET.displayName);
  expect(breadcrumbText()).not.toContain('迟到套图');
});

test.each([
  ['按角色', '角色甲', 'cos-list-characters', 'characterId'],
  ['按署名', '署名甲', 'cos-list-cosers', 'coserId']
])('%s：连翻及随机后面包屑回同一列表，Esc 再回目录，历史仍能前进', async (entry, entityName, channel, filter) => {
  localStorage.clear();
  install();
  const api = window.electronAPI.invoke;
  const original = api.getMockImplementation();
  const records = [COS_SET, ...['s2', 's3'].map(id => ({ ...COS_SET, id, displayName: id }))];
  const type = filter === 'coserId' ? '角色Cos' : null;
  const unfiltered = type ? [{ ...COS_SET, id: 'other', displayName: '另一类型' }, ...records] : records;
  api.mockImplementation(async (name, payload, ...args) => {
    if (name === channel) return { items: [{ id: 'entity', name: entityName, setCount: 3 }], total: 1 };
    const matching = type && payload?.type !== type ? unfiltered : records;
    if (name === 'cos-list-sets') return { items: matching, total: matching.length };
    if (name === 'cos-list-set-ids') return matching.map(record => record.id);
    if (name === 'cos-list-random-set-ids') return matching === records ? ['s3'] : ['other'];
    if (name === 'cos-get-set') return unfiltered.find(record => record.id === payload);
    return original(name, payload, ...args);
  });

  await renderApp();
  fireEvent.click(sidebar().getByRole('button', { name: entry }));
  fireEvent.click(await screen.findByText(entityName));
  if (type) {
    await screen.findByText('另一类型');
    fireEvent.click(screen.getByRole('button', { name: type }));
    await waitFor(() => expect(screen.queryByText('另一类型')).not.toBeInTheDocument());
  }
  fireEvent.click(await screen.findByText('流萤', { exact: true }));
  await screen.findByText('001.jpg');
  expect(sidebar().getByRole('button', { name: entry })).toHaveAttribute('aria-current', 'page');
  fireEvent.keyDown(window, { key: 'd' });
  await waitFor(() => expect(breadcrumbText()).toContain('s2'));
  fireEvent.keyDown(window, { key: 'a' });
  await waitFor(() => expect(breadcrumbText()).toContain(COS_SET.displayName));
  fireEvent.click(screen.getByRole('button', { name: '随机一套' }));
  await waitFor(() => expect(breadcrumbText()).toContain('s3'));
  expect(api).toHaveBeenCalledWith('cos-list-random-set-ids', expect.objectContaining({
    [filter]: 'entity', ...(type ? { type } : {})
  }));
  fireEvent.click(within(screen.getByRole('navigation', { name: '面包屑' })).getByRole('button', { name: entityName }));
  await screen.findByText('流萤', { exact: true });
  if (type) {
    expect(screen.getByRole('button', { name: type, pressed: true })).toBeVisible();
    expect(screen.queryByText('另一类型')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '全部', pressed: false }));
    await screen.findByText('另一类型');
  }
  fireEvent.keyDown(window, { key: ']', metaKey: true });
  await screen.findByText('001.jpg');
  expect(breadcrumbText()).toContain(COS_SET.displayName);
  fireEvent.keyDown(window, { key: 'Escape' });
  await screen.findByText('流萤', { exact: true });
  if (type) {
    expect(screen.getByRole('button', { name: type, pressed: true })).toBeVisible();
    expect(screen.queryByText('另一类型')).not.toBeInTheDocument();
  }
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(await screen.findByText(entityName)).toBeVisible();
  expect(breadcrumbText()).toBe(entry);
});

test('恢复旧手动标签组后，最近添加的专用父级不改写历史里的旧首页', async () => {
  localStorage.clear();
  localStorage.setItem('pav.tabgroup.v1', JSON.stringify([{ history: [
    { kind: 'roots' },
    { kind: 'cos-home' },
    { kind: 'cos-set', setId: 's1', name: COS_SET.displayName, origin: { viewKind: 'recent' } }
  ], historyIndex: 2 }]));
  install();
  await renderApp();
  fireEvent.contextMenu(screen.getByRole('tab'));
  fireEvent.click(screen.getByRole('menuitem', { name: '恢复已保存标签组' }));
  await screen.findByText('001.jpg');
  fireEvent.keyDown(window, { key: '[', metaKey: true });
  expect(await screen.findByRole('button', { name: '最近添加', pressed: false })).toBeVisible();
  fireEvent.keyDown(window, { key: ']', metaKey: true });
  await screen.findByText('001.jpg');
  fireEvent.click(screen.getByRole('button', { name: '全部作品 › 最近添加' }));
  expect(await screen.findByRole('button', { name: '最近添加', pressed: true })).toBeVisible();
  expect(sidebar().getByRole('button', { name: '全部作品' })).toHaveAttribute('aria-current', 'page');
});

test('离开图库期间索引结束，重进不会继续显示旧进度', async () => {
  localStorage.clear();
  install();
  const listeners = new Map();
  window.electronAPI.on = (channel, handler) => {
    if (!listeners.has(channel)) listeners.set(channel, new Set());
    const set = listeners.get(channel);
    set.add(handler);
    return () => set.delete(handler);
  };
  await renderApp();
  const all = sidebar().getByRole('button', { name: '全部作品' });
  fireEvent.click(all);
  await screen.findByText('流萤', { exact: true });
  act(() => listeners.get('cos-index-progress').forEach(listener => listener({ processed: 2, total: 5 })));
  expect(screen.getByRole('button', { name: '正在查找套图 2/5' })).toBeVisible();
  fireEvent.click(sidebar().getByRole('button', { name: '文件夹' }));
  fireEvent.click(all);
  await screen.findByText('流萤', { exact: true });
  expect(screen.getByRole('button', { name: '图库状态' })).toBeVisible();
  expect(screen.queryByText(/正在查找套图/)).not.toBeInTheDocument();
});
