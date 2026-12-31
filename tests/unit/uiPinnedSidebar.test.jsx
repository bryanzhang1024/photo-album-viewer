import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../../src/ui/App';
import CHANNELS from '../../src/common/ipc-channels';
import { useWideSidebar } from '../helpers/sidebarLibrary';

const DOWNLOADS = { sourceId: 'downloads', label: 'Downloads', rootPath: '/Users/clover/Downloads', sourceGeneration: 1 };
const COLLECTION = { sourceId: 'collection', label: 'Collection', rootPath: '/Volumes/1TB/Collection', sourceGeneration: 1 };
const MIRROR = { ...COLLECTION, sourceId: 'mirror', rootPath: '/Volumes/1TB-2/Collection' };
const folder = (source, relativePath = '') => ({ kind: 'folder', sourceId: source.sourceId, relativePath });
const roots = { kind: 'roots' };
const favorites = { kind: 'favorites' };
const onDownloads = folder(DOWNLOADS, '同名');
const onCollection = folder(COLLECTION, '下载/同名');
const onArtists = folder(COLLECTION, '兴趣/002-画师');
const onTerada = folder(COLLECTION, '兴趣/002-画师/寺田');
const collectionPath = `${COLLECTION.rootPath}/${onCollection.relativePath}`;
const downloadsPath = `${DOWNLOADS.rootPath}/${onDownloads.relativePath}`;
const tab = (...history) => ({ history, historyIndex: history.length - 1 });
const pinned = (home, ...visits) => ({ ...tab(home, ...visits), pinned: true, pinnedHome: home });

function setup({ tabs = [tab(roots)], activeIndex = 0, restore = false } = {}) {
  const listeners = new Map();
  const emit = (channel, payload) => listeners.get(channel)?.(payload);
  if (!restore) localStorage.setItem('pav.tabs.v1', JSON.stringify({ tabs, activeIndex }));
  const invoke = jest.fn(async (channel, request) => {
    switch (channel) {
      case CHANNELS.LOAD_SOURCE_ROOTS_V1:
        return { ok: true, data: { sources: [DOWNLOADS, COLLECTION, MIRROR] } };
      case CHANNELS.GET_DIRECTORY_LEVEL_V1: {
        const { relativePath, sourceId } = request.ref;
        const path = !relativePath && sourceId === DOWNLOADS.sourceId ? '同名'
          : relativePath === '兴趣' ? onArtists.relativePath
          : relativePath === onArtists.relativePath ? onTerada.relativePath : null;
        const children = path ? [{ name: path.split('/').at(-1), ref: { relativePath: path } }] : [];
        return { ok: true, data: { status: 'ready', directMedia: [], children,
          facts: { childDirectoryCount: children.length, directMediaCount: 0 } } };
      }
      case CHANNELS.LOAD_FAVORITES:
        return { folders: [], albums: [], images: [] };
      case CHANNELS.LIST_DIRECTORY_FILES_V1:
        return { success: true, files: [] };
      default:
        return { ok: true };
    }
  });
  window.electronAPI = {
    invoke,
    on(channel, handler) {
      listeners.set(channel, handler);
      return () => listeners.delete(channel);
    }
  };
  return { ...render(<App />), emit };
}

const sidebar = () => screen.getByRole('complementary', { name: '侧栏' });
const pins = () => within(screen.getByRole('region', { name: '固定标签' }));
const ordinary = () => within(screen.getByRole('region', { name: '已打开标签' }));
const activeTab = () => screen.getByRole('tab', { selected: true });
const menuAction = name => fireEvent.click(screen.getByRole('menuitem', { name, exact: true }));
const tabAction = (target, action) => {
  fireEvent.contextMenu(target);
  menuAction(action);
};
const escape = () => fireEvent.keyDown(document.activeElement, { key: 'Escape' });
const tabCount = () => screen.getAllByRole('tab').length;
const flush = () => fireEvent(window, new Event('beforeunload'));
const folderCard = async name => (await screen.findByText(name, { selector: '.grid-card-name' })).closest('.grid-card');

useWideSidebar();
beforeEach(() => localStorage.clear());
afterEach(() => jest.restoreAllMocks());

test('shows nearest parents first while retaining full paths and distinct volume names', async () => {
  const deep = '兴趣/006-生图参考/01-真人模特';
  setup({ tabs: [tab(folder(COLLECTION, deep)), tab(folder(COLLECTION, '下载')),
    tab(folder(MIRROR, '下载')), tab(folder(DOWNLOADS))] });
  const model = await screen.findByTitle(`${COLLECTION.rootPath}/${deep}`);
  expect(model).toHaveAccessibleName('01-真人模特');
  expect(model).toHaveAccessibleDescription('006-生图参考 ‹ 兴趣 ‹ Collection ‹ 1TB');
  expect(screen.getByTitle(`${COLLECTION.rootPath}/下载`)).toHaveAccessibleDescription('Collection ‹ 1TB');
  expect(screen.getByTitle(`${MIRROR.rootPath}/下载`)).toHaveAccessibleDescription('Collection ‹ 1TB-2');
  expect(ordinary().getByRole('tab', { name: 'Downloads' })).toHaveAccessibleDescription('clover ‹ Users');
});

test('pins the same tab, protects pins from both bulk close actions, and unpins to the ordinary top', async () => {
  setup({ tabs: [tab(roots, favorites), tab(roots), pinned(onCollection), tab(folder(DOWNLOADS))] });
  await screen.findByTitle(collectionPath);
  expect(within(screen.getByRole('banner')).queryByRole('tablist')).toBeNull();
  expect(screen.getByRole('button', { name: '图库与照片来源' })).toHaveAttribute('aria-expanded', 'false');
  tabAction(activeTab(), '固定标签');
  expect(tabCount()).toBe(4);
  expect(pins().getByRole('tab', { name: '我的收藏' })).toBe(activeTab());
  expect(pins().queryByRole('button', { name: /关闭/ })).toBeNull();
  expect(ordinary().getByRole('tablist')).toHaveAttribute('aria-orientation', 'vertical');
  tabAction(ordinary().getByRole('tab', { name: '文件夹' }), '关闭下方标签页');
  expect(tabCount()).toBe(3);
  fireEvent.click(ordinary().getByRole('button', { name: '新建标签页' }));
  expect(tabCount()).toBe(4);
  tabAction(ordinary().getByRole('tab', { name: '文件夹' }), '关闭其他标签页');
  expect(tabCount()).toBe(3);
  expect(pins().getAllByRole('tab')).toHaveLength(2);
  tabAction(pins().getByRole('tab', { name: '我的收藏' }), '取消固定');
  expect(ordinary().getAllByRole('tab')[0]).toHaveAccessibleName('我的收藏');
  expect(tabCount()).toBe(3);
  flush();
  expect(JSON.parse(localStorage.getItem('pav.tabs.v1')).tabs[1]).not.toHaveProperty('pinnedHome');
});

test.each([false, true])('pins a folder card with an existing ordinary tab: %s', async existing => {
  setup({ tabs: [tab(folder(DOWNLOADS)), ...(existing ? [tab(roots, onDownloads)] : [])] });
  expect(screen.queryByRole('region', { name: '固定标签' })).toBeNull();
  tabAction(await folderCard('同名'), '固定为常驻标签');
  expect(activeTab()).toHaveAttribute('title', downloadsPath);
  expect(pins().getAllByRole('tab')).toHaveLength(1);
  expect(tabCount()).toBe(2);
  fireEvent.click(ordinary().getByRole('tab', { name: 'Downloads' }));
  tabAction(await folderCard('同名'), '固定为常驻标签');
  expect(activeTab()).toHaveAttribute('title', downloadsPath);
  expect(tabCount()).toBe(2);
  if (existing) {
    fireEvent.click(screen.getByRole('button', { name: '后退' }));
    expect(pins().getByRole('tab', { name: '同名' })).toBe(activeTab());
    expect(activeTab()).toHaveAccessibleDescription('文件夹');
    fireEvent.click(ordinary().getByRole('tab', { name: 'Downloads' }));
    tabAction(await folderCard('同名'), '固定为常驻标签');
    expect(activeTab()).toHaveAccessibleName('同名');
    expect(tabCount()).toBe(2);
  }
});

test('a folder-card action matches a pin by its home and focuses the other pane without duplicating it', async () => {
  setup({ tabs: [tab(folder(COLLECTION, '兴趣')), pinned(onArtists, onTerada)] });
  await folderCard('002-画师');
  fireEvent.click(screen.getByRole('button', { name: '开启分屏' }));
  const main = screen.getByRole('region', { name: '主窗格' });
  const other = screen.getByRole('region', { name: '副窗格' });
  tabAction(await folderCard('002-画师'), '固定为常驻标签');
  expect(main).toHaveAttribute('data-focused', 'false');
  expect(other).toHaveAttribute('data-focused', 'true');
  expect(activeTab()).toHaveAccessibleName('002-画师');
  expect(tabCount()).toBe(2);
});

test('the pinned tab follows navigation and returns via click-again, button, menu, and close-tab without closing', async () => {
  const { emit } = setup({ tabs: [pinned(onArtists)] });
  const closeWindow = jest.spyOn(window, 'close').mockImplementation(() => {});
  const homeAction = () => pins().queryByRole('button', { name: '回到起点：002-画师' });
  expect(homeAction()).toBeNull();
  fireEvent.click(await folderCard('寺田'));
  expect(activeTab()).toHaveAccessibleName('002-画师');
  expect(activeTab()).toHaveAccessibleDescription('寺田');
  expect(activeTab().querySelector('.tab-drift-dot')).not.toBeNull();
  expect(homeAction()).toHaveAttribute('title', '回到 002-画师');
  // Clicking the active drifted pinned tab returns it directly to pinnedHome (Arc anchor behavior)
  fireEvent.click(activeTab());
  expect(activeTab()).toHaveAccessibleName('002-画师');
  expect(homeAction()).toBeNull();
  const back = screen.getByRole('button', { name: '后退' });
  const forward = screen.getByRole('button', { name: '前进' });
  fireEvent.click(back);
  expect(activeTab()).toHaveAccessibleDescription('寺田');
  expect(homeAction()).not.toBeNull();
  fireEvent.click(homeAction());
  expect(homeAction()).toBeNull();
  fireEvent.click(back);
  expect(activeTab()).toHaveAccessibleDescription('寺田');
  fireEvent.click(forward);
  expect(homeAction()).toBeNull();
  fireEvent.click(back);
  tabAction(activeTab(), '回到起点');
  expect(homeAction()).toBeNull();
  fireEvent.click(back);
  fireEvent.keyDown(window, { key: 'w', metaKey: true });
  expect(homeAction()).toBeNull();
  fireEvent.click(back);
  act(() => emit(CHANNELS.MENU_COMMAND, { command: 'close-tab' }));
  expect(homeAction()).toBeNull();
  flush();
  const atHome = localStorage.getItem('pav.tabs.v1');
  fireEvent.keyDown(window, { key: 'w', metaKey: true });
  flush();
  expect(localStorage.getItem('pav.tabs.v1')).toBe(atHome);
  expect(tabCount()).toBe(1);
  expect(closeWindow).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: 'w', metaKey: true, shiftKey: true });
  expect(closeWindow).toHaveBeenCalledTimes(1);
});

test('restores pinned tabs back to home on launch while preserving ordinary tabs and manual tab groups', async () => {
  const app = setup({ tabs: [tab(roots), tab(onArtists)], activeIndex: 1 });
  await folderCard('寺田');
  flush(); // Prime the session cache before adding pin metadata to the same history.
  tabAction(activeTab(), '固定标签');
  flush();
  expect(JSON.parse(localStorage.getItem('pav.tabs.v1')).tabs[0]).toMatchObject(pinned(onArtists));
  fireEvent.click(await folderCard('寺田'));
  tabAction(activeTab(), '保存当前标签组');
  flush();
  const saved = pinned(onArtists, onTerada);
  expect(JSON.parse(localStorage.getItem('pav.tabs.v1')).tabs[0]).toMatchObject(saved);
  expect(JSON.parse(localStorage.getItem('pav.tabgroup.v1')).tabs[0]).toMatchObject(saved);
  app.unmount();
  setup({ restore: true });
  // Launch restore resets drifted pinned tab back to its pinnedHome anchor
  expect(activeTab()).toHaveAccessibleName('002-画师');
  expect(pins().queryByRole('button', { name: '回到起点：002-画师' })).toBeNull();
  expect(ordinary().getByRole('tab', { name: '文件夹' })).toBeInTheDocument();
  tabAction(activeTab(), '取消固定');
  tabAction(activeTab(), '恢复已保存标签组');
  expect(pins().getByRole('tab', { name: '002-画师' })).toBe(activeTab());
  expect(activeTab()).toHaveAccessibleDescription('寺田');
  expect(pins().getByRole('button', { name: '回到起点：002-画师' })).toBeInTheDocument();
});

test('dragging can reorder either group but cannot move a tab across groups', async () => {
  setup({ tabs: [pinned(onArtists), pinned(favorites), tab(roots), tab(folder(DOWNLOADS))] });
  await ordinary().findByRole('tab', { name: 'Downloads' });
  const names = () => screen.getAllByRole('tab').map(node => node.getAttribute('aria-label'));
  const drag = (source, target) => {
    const from = screen.getByRole('tab', { name: source }).closest('.tab-row');
    const to = screen.getByRole('tab', { name: target }).closest('.tab-row');
    const dataTransfer = { setData: jest.fn() };
    fireEvent.dragStart(from, { dataTransfer });
    fireEvent.dragOver(to, { dataTransfer });
    fireEvent.drop(to, { dataTransfer });
    fireEvent.dragEnd(from, { dataTransfer });
  };
  drag('002-画师', 'Downloads');
  drag('文件夹', '我的收藏');
  expect(names()).toEqual(['002-画师', '我的收藏', '文件夹', 'Downloads']);
  drag('002-画师', '我的收藏');
  drag('文件夹', 'Downloads');
  expect(names()).toEqual(['我的收藏', '002-画师', 'Downloads', '文件夹']);
});

test('hovering opens the rail and leaving it closes the overlay', async () => {
  localStorage.setItem('pav.sidebar.autoHide.v1', 'true');
  setup();
  const rail = sidebar();
  await ordinary().findByRole('tab', { name: '文件夹' });
  fireEvent.mouseEnter(rail);
  expect(rail).toHaveAttribute('data-overlay', 'true');
  fireEvent.mouseLeave(rail);
  expect(rail).toHaveAttribute('data-overlay', 'false');
});

test('pointer selection and passive focus restoration do not hold the overlay open', async () => {
  localStorage.setItem('pav.sidebar.autoHide.v1', 'true');
  setup({ tabs: [tab(roots), tab(onCollection)] });
  const rail = sidebar();
  const otherTab = await ordinary().findByTitle(collectionPath);
  fireEvent.mouseEnter(rail);
  await userEvent.click(otherTab);
  expect(activeTab()).toBe(otherTab);
  fireEvent.mouseLeave(rail);
  expect(rail).toHaveAttribute('data-overlay', 'false');
  fireEvent.mouseEnter(rail);
  act(() => { otherTab.blur(); otherTab.focus(); });
  fireEvent.mouseLeave(rail);
  expect(rail).toHaveAttribute('data-overlay', 'false');
  act(() => { otherTab.blur(); otherTab.focus(); });
  expect(rail).toHaveAttribute('data-overlay', 'false');
});

test.each([
  ['pointer movement beyond the sidebar', rail => {
    jest.spyOn(rail, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 248, top: 40, bottom: 800 });
    fireEvent(window, new MouseEvent('pointermove', { clientX: 150, clientY: 100 }));
    expect(rail).toHaveAttribute('data-overlay', 'true');
    fireEvent(window, new MouseEvent('pointermove', { clientX: 250, clientY: 100 }));
  }],
  ['pointer leaving the window', () => fireEvent.mouseLeave(document)],
  ['window losing focus', () => fireEvent.blur(window)]
])('the hover overlay closes on %s without a sidebar mouseleave', async (_reason, leave) => {
  localStorage.setItem('pav.sidebar.autoHide.v1', 'true');
  setup();
  const rail = sidebar();
  await ordinary().findByRole('tab', { name: '文件夹' });
  fireEvent.mouseEnter(rail);
  expect(rail).toHaveAttribute('data-overlay', 'true');
  leave(rail);
  expect(rail).toHaveAttribute('data-overlay', 'false');
});

test('the sidebar menu restores focus without trapping the mouse-driven overlay', async () => {
  localStorage.setItem('pav.sidebar.autoHide.v1', 'true');
  setup({ tabs: [pinned(onCollection)] });
  const anchor = await pins().findByTitle(collectionPath);
  const rail = sidebar();
  fireEvent.mouseEnter(rail);
  act(() => anchor.focus());
  fireEvent.contextMenu(anchor);
  expect(screen.getByRole('menu')).toContainElement(document.activeElement);
  escape();
  expect(screen.queryByRole('menu')).toBeNull();
  expect(anchor).toHaveFocus();
  expect(rail).toHaveAttribute('data-overlay', 'true');
  fireEvent.mouseLeave(rail);
  expect(rail).toHaveAttribute('data-overlay', 'false');
});

test('rail preserves layout, survives menus and drag, and consumes Esc before directory up', async () => {
  const { container } = setup({ tabs: [pinned(onCollection)] });
  await pins().findByTitle(collectionPath);
  const rail = sidebar();
  fireEvent.click(screen.getByRole('button', { name: '自动收起侧栏' }));
  expect(rail).toHaveAttribute('data-rail', 'true');
  expect(rail).toHaveAttribute('data-overlay', 'false');
  const main = container.querySelector('.browse-panes');
  const direction = main.dataset.direction;
  fireEvent.mouseEnter(rail);
  expect(rail).toHaveAttribute('data-overlay', 'true');
  fireEvent.contextMenu(activeTab());
  fireEvent.mouseLeave(document);
  expect(rail).toHaveAttribute('data-overlay', 'true');
  escape(); // menu is the top layer
  expect(activeTab()).toHaveAttribute('title', collectionPath);
  expect(screen.queryByRole('menu')).toBeNull();
  expect(rail).toHaveAttribute('data-overlay', 'false');

  fireEvent.mouseEnter(rail);
  fireEvent.dragStart(pins().getByTitle(collectionPath), { dataTransfer: { setData: jest.fn() } });
  fireEvent.blur(window);
  expect(rail).toHaveAttribute('data-overlay', 'true');
  fireEvent.dragEnd(rail);
  expect(rail).toHaveAttribute('data-overlay', 'false');

  const user = userEvent.setup();
  const toolbar = screen.getByRole('banner');
  const toolbarControls = toolbar.querySelectorAll('button:not(:disabled), input:not(:disabled)');
  act(() => toolbarControls[toolbarControls.length - 1].focus());
  await user.tab();
  expect(rail).toContainElement(document.activeElement);
  expect(rail).toHaveAttribute('data-overlay', 'true');
  fireEvent(window, new MouseEvent('pointermove', { clientX: 300, clientY: 100 }));
  expect(rail).toHaveAttribute('data-overlay', 'true');
  escape();
  expect(rail).toHaveAttribute('data-overlay', 'false');
  expect(screen.getByRole('button', { name: '固定展开侧栏' })).toHaveFocus();
  expect(activeTab()).toHaveAttribute('title', collectionPath);
  expect(container.querySelector('.browse-panes')).toBe(main);
  expect(main).toHaveAttribute('data-direction', direction);
  escape();
  expect(activeTab()).toHaveAccessibleName('同名');
  expect(activeTab()).toHaveAccessibleDescription('下载');
});

test('narrow overlay never writes the wide-window preference; legacy tab shortcuts still work', async () => {
  const { emit } = setup({ tabs: [tab(onDownloads)] });
  await waitFor(() => expect(activeTab()).toHaveAttribute('title', downloadsPath));
  const resize = (width) => {
    window.innerWidth = width;
    fireEvent(window, new Event('resize'));
  };
  resize(1099);
  const toggle = await screen.findByRole('button', { name: '展开侧栏浮层' });
  fireEvent.click(toggle);
  const rail = sidebar();
  expect(rail).toHaveAttribute('data-overlay', 'true');
  jest.spyOn(rail, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 248, top: 40, bottom: 800 });
  fireEvent(window, new MouseEvent('pointermove', { clientX: 110, clientY: 30 }));
  expect(rail).toHaveAttribute('data-overlay', 'true');
  fireEvent.mouseEnter(rail);
  fireEvent.click(activeTab());
  fireEvent.mouseLeave(rail);
  expect(rail).toHaveAttribute('data-overlay', 'false');
  expect(localStorage.getItem('pav.sidebar.autoHide.v1')).toBeNull();
  resize(1100);
  await waitFor(() => expect(sidebar()).toHaveAttribute('data-rail', 'false'));
  fireEvent.click(screen.getByRole('button', { name: '自动收起侧栏' }));
  resize(950);
  fireEvent.click(await screen.findByRole('button', { name: '展开侧栏浮层' }));
  expect(localStorage.getItem('pav.sidebar.autoHide.v1')).toBe('true');
  resize(1400);
  await screen.findByRole('button', { name: '固定展开侧栏' });

  act(() => emit(CHANNELS.MENU_COMMAND, { command: 'view-list' }));
  expect(screen.getByRole('button', { name: '列表视图' })).toHaveAttribute('aria-pressed', 'true');
  act(() => emit(CHANNELS.MENU_COMMAND, { command: 'view-grid' }));
  expect(screen.getByRole('button', { name: '图标视图' })).toHaveAttribute('aria-pressed', 'true');
  act(() => emit(CHANNELS.MENU_COMMAND, { command: 'new-tab' }));
  expect(tabCount()).toBe(2);
  const closeWindow = jest.spyOn(window, 'close').mockImplementation(() => {});
  fireEvent.keyDown(window, { key: 'w', metaKey: true });
  expect(tabCount()).toBe(1);
  expect(closeWindow).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: 'w', metaKey: true });
  expect(closeWindow).toHaveBeenCalledTimes(1);
});
