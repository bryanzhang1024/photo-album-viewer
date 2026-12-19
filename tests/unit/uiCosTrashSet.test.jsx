import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import CosSetListPage from '../../src/ui/features/cos/CosSetListPage';
import CosSetAlbumPage from '../../src/ui/features/cos/CosSetAlbumPage';

const SETS = [
  { id: 'set-a', locationId: 'loc-a', displayName: '春', imageCount: 2 },
  { id: 'set-b', locationId: 'loc-b', displayName: '夏', imageCount: 3 }
];
const confirmation = (name) => ({
  message: `将套图「${name}」移到废纸篓？以后不会自动补回，配对视频不动。`,
  confirmLabel: '移到废纸篓'
});

function setup({ album = false, imagesPage } = {}) {
  window.localStorage.clear();
  const callbacks = new Map();
  const confirm = jest.fn().mockResolvedValue(true);
  let sets = SETS;
  const invoke = jest.fn(async (channel, ...args) => {
    switch (channel) {
      case 'cos-list-sets':
        return { items: sets, total: sets.length };
      case 'cos-get-status':
        return { roots: [{ id: 'root-a', status: 'online' }], state: 'ready' };
      case 'confirm-dialog':
        return confirm(...args);
      case 'cos-trash-set': {
        const { setId, locationId } = args[0];
        sets = sets.filter(set => set.id !== setId);
        return { success: true, partialFailure: true, warning: '排除记录状态待核验', removedSetId: setId, locationId };
      }
      case 'cos-get-set-images':
        return imagesPage || {
          success: true, set: SETS[0], locationId: 'loc-a', totalCount: 1,
          images: [{ path: '/fixture/picture.jpg', name: 'picture.jpg', size: 1, mtimeMs: 10 }]
        };
      case 'load-favorites':
        return { folders: [], albums: [], images: [] };
      default:
        return null;
    }
  });
  window.electronAPI = {
    invoke,
    platform: 'darwin',
    on: (channel, listener) => {
      const listeners = callbacks.get(channel) || new Set();
      callbacks.set(channel, listeners);
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
  const navigate = jest.fn();
  render(album ? <CosSetAlbumPage setId="set-a" onNavigateSet={navigate} /> : <CosSetListPage />);
  return {
    invoke, confirm, navigate,
    emit: (channel, payload) => act(() => {
      for (const handle of [...(callbacks.get(channel) || [])]) handle(payload);
    })
  };
}

afterEach(() => { delete window.electronAPI; });

test('右键删除目标是右键卡而非已高亮卡，立即更新数量并播报警告', async () => {
  const { invoke, confirm } = setup();
  const second = await screen.findByText('夏');
  fireEvent.keyDown(window, { key: 'Home' });
  expect(screen.getByText('春').closest('.grid-card')).toHaveClass('selected');
  fireEvent.contextMenu(second);
  const menu = await screen.findByRole('menu', { name: '套图菜单' });
  fireEvent.keyDown(window, { key: 'Delete' });
  expect(confirm).not.toHaveBeenCalled();
  fireEvent.click(within(menu).getByRole('menuitem', { name: '移到废纸篓…' }));
  expect(confirm).toHaveBeenCalledWith(confirmation('夏'));
  expect(await screen.findByText('排除记录状态待核验')).toBeInTheDocument();
  expect(invoke).toHaveBeenCalledWith('cos-trash-set', { setId: 'set-b', locationId: 'loc-b' });
  expect(screen.queryByText('夏')).not.toBeInTheDocument();
  expect(screen.getByText('春')).toBeInTheDocument();
  expect(screen.getByText('1 套')).toBeInTheDocument();
});

test.each([
  { key: 'Delete' }, { key: 'Backspace', metaKey: true }
])('键盘 %j 确认同一套图，取消不发删除请求', async (key) => {
  const { invoke, confirm } = setup();
  confirm.mockResolvedValue(false);
  expect(await screen.findByText('春')).toBeInTheDocument();
  fireEvent.keyDown(window, { key: 'Home' });
  await act(async () => { fireEvent.keyDown(window, key); });
  expect(confirm).toHaveBeenCalledWith(confirmation('春'));
  expect(invoke.mock.calls.some(([channel]) => channel === 'cos-trash-set')).toBe(false);
});

test('裸 Backspace、连按、编辑焦点以及确认框打开时不再发起删除', async () => {
  const { confirm, invoke } = setup();
  let cancel;
  confirm.mockImplementation(() => new Promise(resolve => { cancel = () => resolve(false); }));
  await screen.findByText('春');
  fireEvent.keyDown(window, { key: 'Home' });
  fireEvent.keyDown(window, { key: 'Backspace' });
  fireEvent.keyDown(window, { key: 'Delete', repeat: true });
  const input = document.createElement('input');
  document.body.appendChild(input);
  try {
    input.focus();
    fireEvent.keyDown(window, { key: 'Delete' });
    fireEvent.keyDown(input, { key: 'Backspace', metaKey: true });
  } finally {
    input.remove();
  }
  expect(confirm).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: 'Delete' });
  fireEvent.keyDown(window, { key: 'Delete' });
  expect(confirm).toHaveBeenCalledTimes(1);
  await act(async () => { cancel(); });
  expect(invoke.mock.calls.some(([channel]) => channel === 'cos-trash-set')).toBe(false);
});

test('套内 Delete 不删整套，收到已删事件保留当前页面并清空旧照片', async () => {
  const { invoke, emit, navigate, confirm } = setup({ album: true });
  await screen.findByText('picture.jpg');
  fireEvent.keyDown(window, { key: 'Home' });
  await act(async () => { fireEvent.keyDown(window, { key: 'Delete' }); });
  expect(confirm.mock.calls.every(([request]) => !request.message.includes('套图'))).toBe(true);
  expect(invoke.mock.calls.some(([channel]) => channel === 'cos-trash-set')).toBe(false);
  emit('cos-set-updated', { removedSetId: 'set-a', locationId: 'loc-a' });
  expect(await screen.findByText('套图已移到废纸篓')).toBeInTheDocument();
  expect(screen.queryByText('picture.jpg')).not.toBeInTheDocument();
  expect(navigate).not.toHaveBeenCalled();
});

test('已删事件淘汰还没返回的套内照片请求', async () => {
  let resolvePage;
  const imagesPage = new Promise(resolve => { resolvePage = resolve; });
  const { emit, invoke } = setup({ album: true, imagesPage });
  expect(invoke).toHaveBeenCalledWith('cos-get-set-images', 'set-a', expect.any(Object));
  emit('cos-set-updated', { removedSetId: 'set-a', locationId: 'loc-a' });
  await act(async () => {
    resolvePage({ images: [{ name: '旧照片.jpg', path: '/fixture/old.jpg' }], totalCount: 1 });
  });
  expect(screen.queryByText('旧照片.jpg')).not.toBeInTheDocument();
  expect(screen.getByText('套图已移到废纸篓')).toBeInTheDocument();
});

test('重开已移除的套图时显示友好提示', async () => {
  setup({ album: true, imagesPage: { success: false, code: 'SET_TRASHED' } });
  await waitFor(() => expect(screen.getByText('套图已移到废纸篓')).toBeInTheDocument());
});
