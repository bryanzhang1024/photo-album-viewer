import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from '../../src/ui/App';
import CHANNELS from '../../src/common/ipc-channels';
import { useWideSidebar } from '../helpers/sidebarLibrary';

const DOWNLOADS = {
  sourceId: 'src_11111111-1111-4111-8111-111111111111', label: 'Downloads',
  rootPath: '/Users/test/Downloads', sourceGeneration: 1
};
const COLLECTION = {
  sourceId: 'src_22222222-2222-4222-8222-222222222222', label: 'Collection',
  rootPath: '/Volumes/Collection', sourceGeneration: 3
};
const folder = (sourceId, relativePath = '') => ({ kind: 'folder', sourceId, relativePath });
const favorites = { kind: 'favorites' };
const roots = { kind: 'roots' };
const onDownloads = folder(DOWNLOADS.sourceId, '同名');
const onCollection = folder(COLLECTION.sourceId, '下载/同名');

function folderEntry(id, location, source) {
  const absolutePath = [source.rootPath, location.relativePath].filter(Boolean).join('/');
  return { id, target: { ...location, sourceGeneration: source.sourceGeneration }, available: true,
    absolutePath, labelHint: { title: absolutePath.split('/').at(-1), path: absolutePath } };
}
const downloadsPin = folderEntry('downloads', onDownloads, DOWNLOADS);
const collectionPin = folderEntry('collection', onCollection, COLLECTION);
const favoritesPin = { id: 'fav', target: favorites, available: true, labelHint: { title: '我的收藏' } };

function setup({ history = [[roots]], entries = [], startup } = {}) {
  let snapshot = { revision: 0, entries };
  const listeners = new Map();
  const emit = (channel, payload) => listeners.get(channel)?.(payload);
  localStorage.setItem('pav.tabs.v1', JSON.stringify(history.map(visits => ({
    history: visits, historyIndex: visits.length - 1
  }))));
  const invoke = jest.fn(async (channel, request) => {
    switch (channel) {
      case CHANNELS.PINNED_ENTRIES_LIST:
        return { ok: true, snapshot };
      case CHANNELS.PINNED_ENTRIES_MUTATE: {
        const current = snapshot.entries;
        let next;
        if (request.action === 'add') {
          const source = [DOWNLOADS, COLLECTION].find(root => root.sourceId === request.target.sourceId);
          next = [...current, source ? folderEntry('new', request.target, source) : favoritesPin];
        } else if (request.action === 'relink') {
          next = current.map(entry => entry.id === request.id ? { ...collectionPin, id: entry.id } : entry);
        } else if (request.action === 'reorder') {
          next = request.ids.map(id => current.find(entry => entry.id === id));
        } else {
          next = current.filter(entry => entry.id !== request.id);
        }
        snapshot = { revision: snapshot.revision + 1, entries: next };
        return { ok: true, snapshot };
      }
      case CHANNELS.LOAD_SOURCE_ROOTS_V1:
        return { ok: true, data: { sources: [DOWNLOADS, COLLECTION] } };
      case CHANNELS.GET_DIRECTORY_LEVEL_V1: {
        const current = request.ref.relativePath;
        const children = !current ? [{ name: '同名', ref: { relativePath: '同名' } }] : [];
        return { ok: true, data: { status: 'ready', directMedia: [], children,
          facts: { childDirectoryCount: children.length, directMediaCount: 0 } } };
      }
      case CHANNELS.SELECT_DIRECTORY:
        return collectionPin.absolutePath;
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
  const view = render(<App startup={startup} />);
  return {
    ...view, invoke, emit,
    updatePins(next) {
      snapshot = next;
      act(() => emit(CHANNELS.PINNED_ENTRIES_UPDATED, next));
    }
  };
}

const sidebar = () => screen.getByRole('complementary', { name: '侧栏' });
const pins = () => within(screen.getByRole('region', { name: '常驻入口' }));
const activeTab = () => screen.getByRole('tab', { selected: true });
const menuAction = name => fireEvent.click(screen.getByRole('menuitem', { name, exact: true }));
const escape = () => fireEvent.keyDown(document.activeElement, { key: 'Escape' });
const tabCount = () => screen.getAllByRole('tab').length;

useWideSidebar();
beforeEach(() => localStorage.clear());
afterEach(() => jest.restoreAllMocks());

test('pins the right-clicked tab current location, and group restore / close below leave pins alone', async () => {
  const { invoke } = setup({ history: [[roots, favorites], [roots], [roots]] });
  await act(async () => {});
  expect(within(sidebar()).getByRole('tablist')).toHaveAttribute('aria-orientation', 'vertical');
  expect(within(screen.getByRole('banner')).queryByRole('tablist')).toBeNull();
  expect(screen.getByRole('button', { name: '图库与照片来源' })).toHaveAttribute('aria-expanded', 'false');

  fireEvent.contextMenu(screen.getByRole('tab', { name: '我的收藏' }));
  menuAction('设为常驻');
  await pins().findByRole('button', { name: '我的收藏' });
  expect(invoke).toHaveBeenCalledWith(CHANNELS.PINNED_ENTRIES_MUTATE, {
    action: 'add', revision: 0, target: favorites, labelHint: { title: '我的收藏' }
  });
  expect(pins().queryByRole('button', { name: /关闭/ })).toBeNull();

  fireEvent.contextMenu(activeTab());
  menuAction('保存当前标签组');
  fireEvent.contextMenu(activeTab());
  menuAction('关闭下方标签页');
  expect(tabCount()).toBe(1);
  expect(within(sidebar()).getByRole('button', { name: '新建标签页' })).toBeVisible();
  fireEvent.contextMenu(activeTab());
  menuAction('恢复已保存标签组');
  expect(tabCount()).toBe(3);
  expect(pins().getByRole('button', { name: '我的收藏' })).toBeVisible();
  fireEvent.contextMenu(activeTab());
  menuAction('取消常驻');
  await waitFor(() => expect(pins().queryByRole('button', { name: '我的收藏' })).toBeNull());
});

test('pins a folder card without entering it and distinguishes identical labels by parent and tooltip', async () => {
  const { container, invoke } = setup({ history: [[folder(DOWNLOADS.sourceId)]], entries: [collectionPin] });
  await screen.findByText('同名', { selector: '.grid-card-name' });
  const card = container.querySelector('.grid-card');
  fireEvent.contextMenu(card);
  menuAction('设为常驻');
  await waitFor(() => expect(pins().getAllByRole('button', { name: '同名' })).toHaveLength(2));
  expect(activeTab()).toHaveAccessibleName('Downloads');
  expect(invoke).toHaveBeenCalledWith(CHANNELS.PINNED_ENTRIES_MUTATE, expect.objectContaining({
    target: downloadsPin.target
  }));
  const [collection, downloads] = pins().getAllByRole('button', { name: '同名' });
  expect(collection).toHaveAccessibleDescription('Volumes / Collection / 下载');
  expect(downloads).toHaveAccessibleDescription('Users / test / Downloads');
  expect(collection).toHaveAttribute('title', collectionPin.absolutePath);
  expect(downloads).toHaveAttribute('title', downloadsPin.absolutePath);
  fireEvent.contextMenu(card);
  menuAction('取消常驻');
  await waitFor(() => expect(pins().getAllByRole('button', { name: '同名' })).toHaveLength(1));
});

test('uses current locations only; focuses a matching split pane without replacing its neighbor', async () => {
  setup({ history: [[roots], [onCollection], [onDownloads, favorites]], entries: [collectionPin, downloadsPin] });
  await pins().findByTitle(collectionPin.absolutePath);
  fireEvent.click(screen.getByRole('tab', { name: '同名' }));
  fireEvent.click(screen.getByRole('tab', { name: '文件夹' }));
  fireEvent.click(screen.getByRole('button', { name: '开启分屏' }));
  const main = screen.getByRole('region', { name: '主窗格' });
  const other = screen.getByRole('region', { name: '副窗格' });
  expect(main).toHaveAttribute('data-focused', 'true');

  fireEvent.click(pins().getByTitle(collectionPin.absolutePath));
  await waitFor(() => expect(other).toHaveAttribute('data-focused', 'true'));
  expect(tabCount()).toBe(3);
  fireEvent.click(pins().getByTitle(collectionPin.absolutePath));
  await waitFor(() => expect(activeTab()).toHaveAttribute('title', collectionPin.absolutePath));
  expect(tabCount()).toBe(3);

  fireEvent.click(pins().getByTitle(downloadsPin.absolutePath));
  await waitFor(() => expect(activeTab()).toHaveAttribute('title', downloadsPin.absolutePath));
  expect(tabCount()).toBe(4);
  expect(other).toHaveAttribute('data-focused', 'true');
  expect(within(main).getByRole('heading', { name: '最近有变化' })).toBeVisible();
  fireEvent.keyDown(window, { key: 'w', metaKey: true });
  expect(tabCount()).toBe(3);
  expect(pins().getByTitle(downloadsPin.absolutePath)).toBeVisible();
});

test('selects an existing invisible tab in the focused pane and keeps the other pane', async () => {
  setup({ history: [[onDownloads], [onCollection], [favorites]], entries: [favoritesPin] });
  await pins().findByRole('button', { name: '我的收藏' });
  fireEvent.click(screen.getByRole('button', { name: '开启分屏' }));
  const other = screen.getByRole('region', { name: '副窗格' });
  const crumbs = await within(other).findByLabelText('面包屑');
  fireEvent.click(pins().getByRole('button', { name: '我的收藏' }));
  expect(activeTab()).toHaveAccessibleName('我的收藏');
  expect(tabCount()).toBe(3);
  expect(other).toContainElement(crumbs);
  expect(other).toHaveAttribute('data-focused', 'false');
});

test('relink keeps the entry and external updates appear in an ephemeral window without writing auto-session', async () => {
  const app = setup({ startup: { ephemeral: true, initialLocation: roots } });
  const original = localStorage.getItem('pav.tabs.v1');
  app.updatePins({ revision: 2, entries: [{ ...downloadsPin, available: false, absolutePath: null }] });
  fireEvent.click(pins().getByRole('button', { name: '同名（位置未连接）' }));
  await screen.findByRole('menu', { name: '常驻入口菜单' });
  menuAction('重新定位');
  await pins().findByTitle(collectionPin.absolutePath);
  expect(app.invoke).toHaveBeenCalledWith(CHANNELS.PINNED_ENTRIES_MUTATE, {
    action: 'relink', revision: 2, id: 'downloads', absolutePath: collectionPin.absolutePath
  });
  expect(app.invoke).not.toHaveBeenCalledWith(CHANNELS.SAVE_SOURCE_ROOT_V1, expect.anything());
  fireEvent.click(pins().getByTitle(collectionPin.absolutePath));
  await waitFor(() => expect(tabCount()).toBe(2));
  fireEvent(window, new Event('beforeunload'));
  expect(localStorage.getItem('pav.tabs.v1')).toBe(original);
});

test('pin drops are scoped to the pin section and include the revision captured at drag start', async () => {
  const { invoke } = setup({ entries: [downloadsPin, collectionPin] });
  const first = (await pins().findByTitle(downloadsPin.absolutePath)).closest('.pin-row');
  const second = pins().getByTitle(collectionPin.absolutePath).closest('.pin-row');
  jest.spyOn(second, 'getBoundingClientRect').mockReturnValue({ top: 20, height: 20 });
  const transfer = { setData: jest.fn() };
  fireEvent.dragStart(first, { dataTransfer: transfer });
  fireEvent.drop(activeTab(), { dataTransfer: transfer });
  expect(invoke.mock.calls.some(([channel]) => channel === CHANNELS.PINNED_ENTRIES_MUTATE)).toBe(false);
  fireEvent.dragEnd(first, { dataTransfer: transfer });
  fireEvent.dragStart(first, { dataTransfer: transfer });
  const event = new MouseEvent('drop', { clientY: 39, bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: transfer });
  fireEvent(second, event);
  await waitFor(() => expect(pins().getAllByRole('button')[0]).toHaveAttribute('title', collectionPin.absolutePath));
  expect(invoke).toHaveBeenCalledWith(CHANNELS.PINNED_ENTRIES_MUTATE, {
    action: 'reorder', revision: 0, ids: ['collection', 'downloads']
  });
});

test('rail floats on hover, focus and click, survives menus and drag, and consumes Esc before directory up', async () => {
  const { container } = setup({ history: [[onCollection]], entries: [collectionPin] });
  await pins().findByTitle(collectionPin.absolutePath);
  const rail = sidebar();
  fireEvent.click(screen.getByRole('button', { name: '自动收起侧栏' }));
  expect(rail).toHaveAttribute('data-rail', 'true');
  expect(rail).toHaveAttribute('data-overlay', 'false');
  const main = container.querySelector('.browse-panes');
  const direction = main.dataset.direction;
  fireEvent.mouseEnter(rail);
  expect(rail).toHaveAttribute('data-overlay', 'true');
  fireEvent.contextMenu(activeTab());
  fireEvent.mouseLeave(rail);
  expect(rail).toHaveAttribute('data-overlay', 'true');
  escape(); // menu is the top layer
  expect(activeTab()).toHaveAttribute('title', collectionPin.absolutePath);
  expect(screen.queryByRole('menu')).toBeNull();

  fireEvent.mouseEnter(rail);
  fireEvent.dragStart(pins().getByTitle(collectionPin.absolutePath), { dataTransfer: { setData: jest.fn() } });
  fireEvent.mouseLeave(rail);
  expect(rail).toHaveAttribute('data-overlay', 'true');
  fireEvent.dragEnd(rail);
  expect(rail).toHaveAttribute('data-overlay', 'false');

  act(() => activeTab().focus());
  expect(rail).toHaveAttribute('data-overlay', 'true');
  escape();
  expect(rail).toHaveAttribute('data-overlay', 'false');
  expect(activeTab()).toHaveAttribute('title', collectionPin.absolutePath);
  expect(container.querySelector('.browse-panes')).toBe(main);
  expect(main).toHaveAttribute('data-direction', direction);
  escape();
  expect(activeTab()).toHaveAccessibleName('下载');
});

test('narrow overlay never writes the wide-window preference; legacy tab shortcuts still work', async () => {
  const { emit } = setup({ history: [[onDownloads]] });
  await waitFor(() => expect(activeTab()).toHaveAttribute('title', downloadsPin.absolutePath));
  const resize = (width) => {
    window.innerWidth = width;
    fireEvent(window, new Event('resize'));
  };
  resize(1099);
  const toggle = await screen.findByRole('button', { name: '展开侧栏浮层' });
  fireEvent.click(toggle);
  expect(sidebar()).toHaveAttribute('data-overlay', 'true');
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
