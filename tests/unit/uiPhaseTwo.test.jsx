import { mockConfirmDialog } from '../helpers/confirmDialogMock';
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import App from '../../src/ui/App';
import { openSidebarLibrary, useWideSidebar } from '../helpers/sidebarLibrary';

useWideSidebar();
import CHANNELS from '../../src/common/ipc-channels';
import { setupMainProcess } from '../helpers/mainProcessHarness';

const SOURCE = { sourceId: 'phase-two', label: '测试图库', rootPath: '/photos' };
const photo = (index) => {
  const name = `photo-${String(index).padStart(2, '0')}.jpg`;
  return { name, relativePath: name, size: 1024 };
};

const key = (name, modifiers = {}) => fireEvent.keyDown(document.activeElement, { key: name, ...modifiers });
const dialog = () => screen.getByRole('dialog', { name: '大图查看器' });
const viewport = () => screen.getByLabelText('文件网格');
const selected = () => viewport().querySelector('.grid-card.selected .grid-card-name');
const openLibrary = async () => {
  render(<App />);
  openSidebarLibrary();
  fireEvent.click(await screen.findByRole('button', { name: SOURCE.label }));
  await screen.findByText(photo(0).name);
  viewport().focus();
};
const showFirstPhoto = () => {
  key('Home');
  key(' ');
  return dialog();
};

function install({ images = [photo(0), photo(1)], nativeInvoke } = {}) {
  const listeners = new Map();
  let currentImages = images;
  const emit = (channel, value) => {
    listeners.get(channel)?.forEach((listener) => listener(value));
  };
  const favorite = { id: 'fav', kind: 'photoSet', path: '/photos/cos', name: '收藏的套图', cosSetId: 'cos' };
  const invoke = jest.fn(async (channel, payload) => {
    switch (channel) {
      case CHANNELS.LOAD_SOURCE_ROOTS_V1:
        return { ok: true, data: { sources: [SOURCE] } };
      case CHANNELS.GET_DIRECTORY_LEVEL_V1:
        return { ok: true, data: {
          locator: { sourceId: SOURCE.sourceId, relativePath: '', absolutePath: SOURCE.rootPath },
          facts: { childDirectoryCount: 0, directMediaCount: currentImages.length },
          children: [],
          directMedia: currentImages
        } };
      case CHANNELS.LOAD_FAVORITES:
        return { folders: [], images: [], albums: [favorite] };
      case CHANNELS.OPEN_FAVORITE_FOLDER:
        return { kind: 'cos-set', setId: 'cos' };
      case CHANNELS.COS_GET_SET:
        return { id: 'cos', displayName: 'Cos 套图' };
      case CHANNELS.COS_GET_SET_IMAGES:
        return { images: [{ name: 'cos.jpg', path: '/photos/cos/cos.jpg' }], totalCount: 1 };
      case CHANNELS.COS_LIST_SET_IDS:
        return ['cos'];
      case CHANNELS.GET_WINDOW_FULLSCREEN:
      case CHANNELS.TOGGLE_WINDOW_FULLSCREEN:
      case CHANNELS.UPDATE_APP_MENU:
        return nativeInvoke?.(channel, payload) ?? false;
      default:
        return { ok: true, success: true };
    }
  });
  window.electronAPI = {
    platform: 'darwin',
    invoke,
    on: jest.fn((channel, listener) => {
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel).add(listener);
      return () => listeners.get(channel).delete(listener);
    })
  };
  return {
    invoke,
    emit,
    replaceImages(next) {
      currentImages = next;
      const [, watch] = invoke.mock.calls.find(([channel, request]) => channel === CHANNELS.WATCH_DIRECTORY_V1 && request.ref);
      emit(CHANNELS.DIRECTORY_CHANGED_V1, { ...watch.ref, paneId: watch.paneId, generation: watch.generation });
    }
  };
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => jest.restoreAllMocks());

test('网格里 Del 和 ⌘⌫ 删除，裸退格和按住重复都不触发', async () => {
  const { invoke } = install();
  const confirm = mockConfirmDialog().mockResolvedValue(true);
  await openLibrary();
  key('Home');
  key('Backspace');
  key('Delete', { repeat: true });
  key('Backspace', { metaKey: true, repeat: true });
  expect(confirm).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalledWith(CHANNELS.TRASH_IMAGE, expect.anything());

  key('Delete');
  key('Delete', { repeat: true });
  await waitFor(() => expect(screen.queryByText(photo(0).name)).not.toBeInTheDocument());
  expect(invoke.mock.calls.filter(([channel]) => channel === CHANNELS.TRASH_IMAGE)).toEqual([
    [CHANNELS.TRASH_IMAGE, { path: '/photos/photo-00.jpg', size: 1024 }]
  ]);
  expect(confirm).toHaveBeenCalledTimes(1);

  key('Home');
  key('Backspace', { metaKey: true });
  await waitFor(() => expect(screen.queryByText(photo(1).name)).not.toBeInTheDocument());
  expect(invoke.mock.calls.filter(([channel]) => channel === CHANNELS.TRASH_IMAGE)).toEqual([
    [CHANNELS.TRASH_IMAGE, { path: '/photos/photo-00.jpg', size: 1024 }],
    [CHANNELS.TRASH_IMAGE, { path: '/photos/photo-01.jpg', size: 1024 }]
  ]);
  expect(confirm).toHaveBeenCalledTimes(2);
});

test('大图 Del 和 ⌘⌫ 删除当前图片但不误关查看器；右键直接关闭', async () => {
  const { invoke } = install();
  const confirm = mockConfirmDialog().mockResolvedValue(true);
  await openLibrary();
  const viewer = showFirstPhoto();
  key('Backspace');
  key('Delete', { repeat: true });
  key('Backspace', { metaKey: true, repeat: true });
  expect(confirm).not.toHaveBeenCalled();

  key('Delete');
  await waitFor(() => expect(within(viewer).getByRole('img', { name: photo(1).name })).toBeVisible());
  expect(invoke).toHaveBeenCalledWith(CHANNELS.TRASH_IMAGE, { path: '/photos/photo-00.jpg', size: 1024 });
  expect(confirm).toHaveBeenCalledTimes(1);

  fireEvent.contextMenu(within(viewer).getByRole('img', { name: photo(1).name }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  expect(selected()).toHaveTextContent(photo(1).name);
});

test('菜单接管方向键、字母和 Enter；Esc 关闭后焦点还给网格', async () => {
  install();
  await openLibrary();
  key('Home');
  fireEvent.contextMenu(screen.getByRole('tab', { selected: true }));
  const menu = screen.getByRole('menu', { name: '标签页菜单' });
  const items = within(menu).getAllByRole('menuitem').filter((item) => !item.disabled);
  expect(items[0]).toHaveFocus();
  key('ArrowDown');
  expect(items[1]).toHaveFocus();
  key('r');
  expect(selected()).toHaveTextContent(photo(0).name);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  key('Home');
  key('Enter', { repeat: true });
  expect(menu).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  key('Escape');
  expect(menu).not.toBeInTheDocument();
  expect(viewport()).toHaveFocus();

  fireEvent.contextMenu(screen.getByRole('tab', { selected: true }));
  expect(screen.getByRole('menuitem', { name: '固定标签' })).toHaveFocus();
  key('ArrowDown');
  key('ArrowDown');
  key('ArrowDown');
  expect(screen.getByRole('menuitem', { name: '保存当前标签组' })).toHaveFocus();
  key('Enter');
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(window.localStorage.getItem('pav.tabgroup.v1')).not.toBeNull();
});

test('网格 ↓ 跨一行，Space 预览；浏览到屏外再 Space 返回会滚到最后看的高亮图', async () => {
  jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900);
  jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(350);
  jest.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(6000);
  install({ images: Array.from({ length: 48 }, (_, index) => photo(index)) });
  await openLibrary();
  const columns = viewport().querySelector('.vg-row').childElementCount;
  expect(columns).toBeGreaterThan(2);
  key('Home');
  key('ArrowDown');
  expect(selected()).toHaveTextContent(photo(columns).name);
  key(' ');
  const viewer = dialog();
  expect(within(viewer).getByRole('img', { name: photo(columns).name })).toBeVisible();

  for (let index = 0; index <= columns; index += 1) key('ArrowLeft');
  const lastImage = photo(47).name;
  expect(within(viewer).getByRole('img', { name: lastImage })).toBeVisible();
  expect(screen.queryByText(lastImage, { selector: '.grid-card-name' })).not.toBeInTheDocument();
  const previousTop = viewport().scrollTop;
  await act(async () => { key(' '); });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(viewport()).toHaveFocus();
  expect(viewport().scrollTop).toBeGreaterThan(previousTop);
  expect(selected()).toHaveTextContent(lastImage);
});

test('外部删掉最后一张关闭大图；再新增图片不会自动开大图，键盘立即可用', async () => {
  const { replaceImages } = install({ images: [photo(0)] });
  await openLibrary();
  showFirstPhoto();
  await act(async () => replaceImages([]));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

  await act(async () => replaceImages([photo(1)]));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await screen.findByText(photo(1).name);
  key('Home');
  expect(selected()).toHaveTextContent(photo(1).name);
  await act(async () => { key(' '); });
  expect(within(dialog()).getByRole('img', { name: photo(1).name })).toBeVisible();
});

test('焦点在工具栏外时 Esc 退层；从收藏进 Cos 套图则 Esc 回收藏', async () => {
  install();
  await openLibrary();
  const search = screen.getByRole('searchbox');
  await act(async () => { fireEvent.change(search, { target: { value: 'photo-01' } }); });
  expect(search).toHaveValue('photo-01');
  screen.getByRole('button', { name: '后退' }).focus();
  expect(search).not.toHaveFocus();
  await act(async () => { key('Escape'); });
  expect(search).not.toBeInTheDocument();
  expect(screen.getByRole('tab', { name: '文件夹' })).toHaveAttribute('aria-selected', 'true');

  const sidebar = within(screen.getByLabelText('侧栏'));
  fireEvent.click(sidebar.getByRole('button', { name: '我的收藏' }));
  fireEvent.click(await screen.findByText('收藏的套图'));
  await screen.findByText('cos.jpg');
  key('Escape');
  expect(await screen.findByText('收藏的套图')).toBeVisible();
  expect(screen.getByRole('tab', { name: '我的收藏' })).toHaveAttribute('aria-selected', 'true');
});

test('F 请求原生全屏，系统全屏事件同时更新菜单标签和大图按钮；退出大图不退出全屏', async () => {
  const { electron, startApp } = setupMainProcess();
  const windowMock = new electron.BrowserWindow();
  require('../../src/main/services/WindowService').createWindow.mockReturnValue(windowMock);
  electron.BrowserWindow.getFocusedWindow.mockReturnValue(windowMock);
  await startApp();
  electron.app.emit('browser-window-created', {}, windowMock);
  const menu = electron.Menu.setApplicationMenu.mock.lastCall[0];
  const { emit } = install({
    nativeInvoke: (channel, payload) => electron.ipcMain._handlers.get(channel)({ sender: windowMock.webContents }, payload)
  });
  windowMock.webContents.send.mockImplementation(emit);
  await openLibrary();
  showFirstPhoto();
  key('t');
  const fullscreen = within(dialog()).getByRole('button', { name: '全屏' });
  expect(fullscreen).toHaveAttribute('aria-pressed', 'false');
  await waitFor(() => expect(menu.getMenuItemById('close-tab').label).toBe('关闭大图'));
  key('f');
  expect(windowMock.setFullScreen).toHaveBeenLastCalledWith(true);
  expect(document.fullscreenElement).toBeFalsy();
  act(() => {
    windowMock.isFullScreen.mockReturnValue(true);
    windowMock.emit('enter-full-screen');
  });
  expect(fullscreen).toHaveAttribute('aria-pressed', 'true');
  expect(menu.getMenuItemById('fullscreen').label).toBe('退出全屏');

  key(' ');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(windowMock.setFullScreen).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(menu.getMenuItemById('close-tab').label).toBe('关闭当前窗口'));
  key('f', { ctrlKey: true, metaKey: true });
  expect(windowMock.setFullScreen).toHaveBeenLastCalledWith(false);
  act(() => {
    windowMock.isFullScreen.mockReturnValue(false);
    windowMock.emit('leave-full-screen');
  });
  expect(menu.getMenuItemById('fullscreen').label).toBe('进入全屏');
});


test('folder and viewer share one favorites load and subscription and ignore older updates', async () => {
  const { emit, invoke } = install();
  await openLibrary();
  const card = viewport().querySelector('.grid-card');
  fireEvent.click(within(card).getByText(photo(0).name));
  const viewerFavorite = within(dialog()).getByRole('button', { name: '收藏' });
  expect(invoke.mock.calls.filter(([channel]) => channel === CHANNELS.LOAD_FAVORITES)).toHaveLength(1);
  expect(window.electronAPI.on.mock.calls.filter(([channel]) => channel === CHANNELS.FAVORITES_UPDATED)).toHaveLength(1);

  await act(async () => emit(CHANNELS.FAVORITES_UPDATED, {
    version: 2, images: [{ path: '/photos/' + photo(0).name }]
  }));
  expect(within(card).getByRole('button', { name: '取消收藏' })).toHaveAttribute('aria-pressed', 'true');
  expect(viewerFavorite).toHaveClass('favorited');
  await act(async () => emit(CHANNELS.FAVORITES_UPDATED, { version: 1, images: [] }));
  expect(viewerFavorite).toHaveClass('favorited');
});
