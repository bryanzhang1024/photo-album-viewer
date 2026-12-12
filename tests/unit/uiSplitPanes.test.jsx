import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from '../../src/ui/App';
import CHANNELS from '../../src/common/ipc-channels';
import { mockConfirmDialog } from '../helpers/confirmDialogMock';

const sources = ['alpha', 'beta', 'gamma'].map(id => ({ sourceId: id, label: id, rootPath: '/' + id }));
const folder = sourceId => ({ kind: 'folder', sourceId, relativePath: '' });

function setup(entries = sources.map(source => folder(source.sourceId)), moveRequest, photos) {
  localStorage.setItem('pav.tabs.v1', JSON.stringify({
    version: 1, activeIndex: 0, tabs: entries.map(location => ({ history: [location], historyIndex: 0 }))
  }));
  const listeners = new Map();
  const invoke = jest.fn(async (channel, request) => {
    if (channel === CHANNELS.MOVE_IMAGES && moveRequest) return moveRequest(request);
    if (channel === CHANNELS.LOAD_SOURCE_ROOTS_V1) return { ok: true, data: { sources } };
    if (channel === CHANNELS.GET_DIRECTORY_LEVEL_V1) {
      const { sourceId, relativePath } = request.ref;
      const name = sourceId + (relativePath ? '-' + relativePath : '') + '.jpg';
      const directMedia = (photos?.[sourceId] || [name]).map(name => ({
        name, relativePath: [relativePath, name].filter(Boolean).join('/'), size: 16, mtimeMs: 10, ino: 20, dev: 1
      }));
      return { ok: true, data: { status: 'ready', directMedia,
        children: relativePath ? [] : ['one', 'two'].map(name => ({ name, ref: { relativePath: name } })),
        facts: { childDirectoryCount: relativePath ? 0 : 2, directMediaCount: 1 } } };
    }
    if (channel === CHANNELS.LOAD_FAVORITES) return { folders: [], albums: [], images: [] };
    if (channel === CHANNELS.LIST_DIRECTORY_FILES_V1) return { success: true, files: [] };
    return { ok: true, success: true, count: 1 };
  });
  window.electronAPI = {
    invoke, send: jest.fn(),
    on(channel, listener) {
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel).add(listener);
      return () => listeners.get(channel).delete(listener);
    }
  };
  const { container } = render(<App />);
  return {
    container, invoke,
    emit: (channel, value) => act(() => listeners.get(channel)?.forEach(listener => listener(value))),
    scans: () => invoke.mock.calls.filter(([channel]) => channel === CHANNELS.GET_DIRECTORY_LEVEL_V1),
    watches: () => invoke.mock.calls.filter(([channel]) => channel === CHANNELS.WATCH_DIRECTORY_V1).map(([, value]) => value)
  };
}

const clickTab = name => fireEvent.click(screen.getByRole('tab', { name }));
const toggle = () => fireEvent.click(screen.getByRole('button', { name: /^(开启|收起)分屏$/ }));
const key = (name, modifiers = {}) => fireEvent.keyDown(document.activeElement, { key: name, ...modifiers });

beforeEach(() => localStorage.clear());
afterEach(() => jest.restoreAllMocks());

test('split reuses the last visited folder, focuses an already visible tab, and replaces only the focused pane', async () => {
  setup();
  await screen.findByText('alpha.jpg');
  clickTab('gamma');
  clickTab('alpha');
  toggle();
  await screen.findByText('gamma.jpg');
  expect(screen.queryByText('beta.jpg')).not.toBeInTheDocument();
  const left = screen.getByText('alpha.jpg').closest('.browse-pane');
  const right = screen.getByText('gamma.jpg').closest('.browse-pane');
  clickTab('gamma');
  expect(right).toHaveAttribute('data-focused', 'true');
  clickTab('beta');
  expect(await within(right).findByText('beta.jpg')).toBeVisible();
  expect(within(left).getByText('alpha.jpg')).toBeVisible();
  toggle();
  expect(screen.getByText('beta.jpg').closest('.browse-pane')).toBe(right);
  expect(screen.queryByText('alpha.jpg')).not.toBeInTheDocument();
  expect(screen.getAllByRole('tab')).toHaveLength(3);
});

test('split without a distinct folder shows roots and creates a tab only when a target is chosen', async () => {
  setup([folder('alpha'), folder('alpha')]);
  await screen.findByText('alpha.jpg');
  toggle();
  const other = screen.getByRole('region', { name: '副窗格' });
  expect(within(other).getByRole('button', { name: 'beta' })).toBeVisible();
  expect(screen.getAllByRole('tab')).toHaveLength(2);
  fireEvent.click(within(other).getByRole('button', { name: 'beta' }));
  expect(await within(other).findByText('beta.jpg')).toBeVisible();
  expect(screen.getAllByRole('tab')).toHaveLength(3);
});

test('commands and live watch events target different owners; closing one pane keeps the other subscription', async () => {
  const app = setup();
  const confirm = mockConfirmDialog().mockResolvedValue(false);
  await screen.findByText('alpha.jpg');
  toggle();
  await screen.findByText('beta.jpg');
  await waitFor(() => expect(app.watches().filter(watch => watch.ref)).toHaveLength(2));
  const watches = app.watches().filter(watch => watch.ref);
  expect(new Set(watches.map(watch => watch.paneId)).size).toBe(2);
  const left = screen.getByRole('region', { name: '主窗格' });
  const right = screen.getByRole('region', { name: '副窗格' });
  fireEvent.click(screen.getByRole('button', { name: '列表视图' }));
  key('a', { metaKey: true });
  expect(left.querySelectorAll('.folder-row.selected')).toHaveLength(1);
  expect(right.querySelectorAll('.grid-card.selected')).toHaveLength(0);

  clickTab('beta');
  expect(screen.getByRole('button', { name: '图标视图' })).toHaveAttribute('aria-pressed', 'true');
  app.emit(CHANNELS.MENU_COMMAND, { command: 'view-list' });
  app.emit(CHANNELS.MENU_COMMAND, { command: 'select-all' });
  expect(right.querySelectorAll('.folder-row.selected')).toHaveLength(1);
  app.emit(CHANNELS.MENU_COMMAND, { command: 'copy' });
  expect(app.invoke).toHaveBeenCalledWith(CHANNELS.COPY_IMAGES_TO_CLIPBOARD, ['/beta/beta.jpg']);
  expect(app.invoke).not.toHaveBeenCalledWith(CHANNELS.COPY_IMAGES_TO_CLIPBOARD, ['/alpha/alpha.jpg']);
  key('Delete');
  expect(confirm).toHaveBeenCalledTimes(1);
  await act(async () => {});
  const before = app.scans().length;
  key('r', { metaKey: true });
  await waitFor(() => expect(app.scans().slice(before).map(([, req]) => req.ref.sourceId)).toEqual(['beta']));
  key('w', { metaKey: true });
  expect(screen.queryByRole('tab', { name: 'beta' })).not.toBeInTheDocument();
  expect(within(left).getByText('alpha.jpg')).toBeVisible();
  const alpha = watches.find(watch => watch.ref.sourceId === 'alpha');
  expect(app.watches().filter(watch => watch.paneId === alpha.paneId)).toEqual([alpha]);
  const afterClose = app.scans().length;
  app.emit(CHANNELS.DIRECTORY_CHANGED_V1, { ...alpha.ref, paneId: alpha.paneId, generation: alpha.generation });
  await waitFor(() => expect(app.scans().slice(afterClose).map(([, req]) => req.ref.sourceId)).toEqual(['alpha']));
});

test('each visible visit keeps its own in-progress search and Cmd+F opens the shared field', async () => {
  setup();
  await screen.findByText('alpha.jpg');
  toggle();
  await screen.findByText('beta.jpg');
  key('f', { metaKey: true });
  const search = await screen.findByRole('searchbox');
  expect(search).toHaveFocus();
  fireEvent.change(search, { target: { value: 'alpha draft' } });
  clickTab('beta');
  expect(search).toHaveValue('');
  fireEvent.change(search, { target: { value: 'beta draft' } });
  clickTab('alpha');
  expect(search).toHaveValue('alpha draft');
  clickTab('beta');
  expect(search).toHaveValue('beta draft');
});

test('orientation responds to content geometry with a dead band, without replacing either grid', async () => {
  const observers = new Map();
  const OriginalResizeObserver = window.ResizeObserver;
  window.ResizeObserver = class {
    constructor(callback) { this.callback = callback; }
    observe(element) { observers.set(element, this.callback); }
    disconnect() {}
  };
  try {
    const { container } = setup();
    await screen.findByText('alpha.jpg');
    toggle();
    await screen.findByText('beta.jpg');
    const area = container.querySelector('.browse-panes');
    const resize = (width, height) => act(() => observers.get(area)([{ target: area, contentRect: { width, height } }]));
    const grids = screen.getAllByLabelText('文件网格');
    resize(1600, 900);
    expect(area).toHaveAttribute('data-direction', 'horizontal');
    resize(980, 1000);
    expect(area).toHaveAttribute('data-direction', 'horizontal');
    resize(900, 1600);
    expect(area).toHaveAttribute('data-direction', 'vertical');
    resize(1000, 980);
    expect(area).toHaveAttribute('data-direction', 'vertical');
    expect(screen.getAllByLabelText('文件网格')).toEqual(grids);
  } finally {
    window.ResizeObserver = OriginalResizeObserver;
  }
});

test('A/D and browser history move only the focused folder; stale watch notifications are ignored', async () => {
  const app = setup([
    { ...folder('alpha'), relativePath: 'one' },
    { ...folder('beta'), relativePath: 'one' }
  ]);
  await screen.findByText('alpha-one.jpg');
  toggle();
  await screen.findByText('beta-one.jpg');
  const left = screen.getByRole('region', { name: '主窗格' });
  const right = screen.getByRole('region', { name: '副窗格' });
  await within(left).findByRole('button', { name: '下一个文件夹' });
  await within(right).findByRole('button', { name: '下一个文件夹' });
  const firstWatch = app.watches().find(watch => watch.ref?.sourceId === 'alpha');
  key('d');
  await within(left).findByText('alpha-two.jpg');
  expect(within(right).getByText('beta-one.jpg')).toBeVisible();
  const n = app.scans().length;
  app.emit(CHANNELS.DIRECTORY_CHANGED_V1, { ...firstWatch.ref, paneId: firstWatch.paneId, generation: firstWatch.generation });
  expect(app.scans()).toHaveLength(n);
  fireEvent.pointerDown(right);
  expect(screen.getByRole('button', { name: '后退' })).toBeDisabled();
  key('d');
  await within(right).findByText('beta-two.jpg');
  fireEvent.click(screen.getByRole('button', { name: '后退' }));
  await within(right).findByText('beta-one.jpg');
  expect(within(left).getByText('alpha-two.jpg')).toBeVisible();
  fireEvent.pointerDown(left);
  await waitFor(() => expect(within(left).getByRole('button', { name: '上一个文件夹' })).toBeEnabled());
  key('a');
  await within(left).findByText('alpha-one.jpg');
  expect(within(right).getByText('beta-one.jpg')).toBeVisible();
});

test('replacing a pane discards its late folder picker response, not the peer pane', async () => {
  const app = setup();
  await screen.findByText('alpha.jpg');
  toggle();
  await screen.findByText('beta.jpg');
  const implementation = app.invoke.getMockImplementation();
  let complete;
  app.invoke.mockImplementation((channel, ...args) => channel === CHANNELS.SELECT_DIRECTORY
    ? new Promise(resolve => { complete = resolve; }) : implementation(channel, ...args));
  app.emit(CHANNELS.MENU_COMMAND, { command: 'open-folder' });
  clickTab('gamma');
  await screen.findByText('gamma.jpg');
  await act(async () => complete('/late-folder'));
  expect(screen.queryByRole('menu', { name: '选择打开方式' })).not.toBeInTheDocument();
  expect(screen.getByText('beta.jpg')).toBeVisible();
  expect(screen.getByText('gamma.jpg')).toBeVisible();
});

test('an offline pane reconnects without a manual refresh or a peer resubscribe', async () => {
  const app = setup();
  await screen.findByText('alpha.jpg');
  toggle();
  await screen.findByText('beta.jpg');
  const alpha = app.watches().find(watch => watch.ref?.sourceId === 'alpha');
  const beta = app.watches().find(watch => watch.ref?.sourceId === 'beta');
  const implementation = app.invoke.getMockImplementation();
  let online = false;
  app.invoke.mockImplementation((channel, request, ...args) => (
    !online && channel === CHANNELS.GET_DIRECTORY_LEVEL_V1 && request.ref.sourceId === 'alpha'
      ? Promise.resolve({ ok: false, error: { message: '位置未连接' } })
      : implementation(channel, request, ...args)
  ));
  jest.useFakeTimers();
  try {
    await act(async () => app.emit(CHANNELS.DIRECTORY_CHANGED_V1, {
      ...alpha.ref, paneId: alpha.paneId, generation: alpha.generation, disconnected: true
    }));
    expect(screen.getByText('位置未连接')).toBeVisible();
    expect(screen.getByText('beta.jpg')).toBeVisible();
    online = true;
    await act(async () => jest.advanceTimersByTime(3000));
    expect(screen.getByText('alpha.jpg')).toBeVisible();
    expect(app.watches().filter(watch => watch.paneId === alpha.paneId && watch.ref)).toEqual([alpha, alpha]);
    expect(app.watches().filter(watch => watch.paneId === beta.paneId)).toEqual([beta]);
  } finally {
    jest.useRealTimers();
  }
});


function photoTransfer() {
  const data = new Map();
  return {
    files: [],
    get types() { return [...data.keys()]; },
    setData(key, value) { data.set(key, value); },
    getData(key) { return data.get(key) || ''; }
  };
}

test('single-pane native drag stays intact, while split body drag and original handle are separate', async () => {
  const requests = jest.fn(async ({ action, directory }) => {
    if (action === 'begin') return { ticket: 'ticket' };
    if (action === 'preview') return { plan: 'plan', title: directory.sourceId, count: 1 };
    if (action === 'commit') return {
      operation: 'undo-id', moved: [{ fromName: 'alpha.jpg', toName: 'alpha.jpg' }], skipped: []
    };
    return { moved: [{ fromName: 'alpha.jpg', toName: 'alpha.jpg' }], skipped: [], canUndo: false };
  });
  setup(undefined, requests);
  const photo = await screen.findByText('alpha.jpg');
  const cover = photo.closest('.grid-card').querySelector('.grid-card-cover');
  fireEvent.dragStart(cover, { dataTransfer: photoTransfer() });
  expect(window.electronAPI.send).toHaveBeenCalledWith(CHANNELS.DRAG_IMAGES, ['/alpha/alpha.jpg']);
  expect(screen.queryByRole('button', { name: '拖出原图' })).not.toBeInTheDocument();

  toggle();
  const beta = await screen.findByText('beta.jpg');
  const left = screen.getByRole('region', { name: '主窗格' });
  const right = beta.closest('.browse-pane');
  const leftCover = within(left).getByText('alpha.jpg').closest('.grid-card').querySelector('.grid-card-cover');
  const transfer = photoTransfer();
  fireEvent.dragStart(leftCover, { dataTransfer: transfer });
  expect(window.electronAPI.send).toHaveBeenCalledTimes(1);
  fireEvent.dragOver(within(right).getByText('one'), { dataTransfer: transfer });
  await within(right).findByText('移动 1 张到「beta」');
  expect(requests).toHaveBeenCalledWith(expect.objectContaining({
    action: 'preview', directory: { sourceId: 'beta', relativePath: '' }
  }));
  fireEvent.drop(within(right).getByText('one'), { dataTransfer: transfer });
  fireEvent.dragEnd(leftCover, { dataTransfer: transfer });
  fireEvent.click(await within(right).findByRole('button', { name: '撤销' }));
  await waitFor(() => expect(requests).toHaveBeenCalledWith({ action: 'undo', operation: 'undo-id' }));

  const external = photoTransfer();
  fireEvent.dragStart(within(left).getByRole('button', { name: '拖出原图' }), { dataTransfer: external });
  expect(window.electronAPI.send).toHaveBeenCalledTimes(2);
  expect(external.types).toEqual([]);
  expect(requests.mock.calls.filter(([request]) => request.action === 'begin')).toHaveLength(1);
});

test('move feedback names destination, pauses while hovered, then auto-dismisses', async () => {
  jest.useFakeTimers();
  try {
    const request = jest.fn(async ({ action }) => {
      if (action === 'begin') return { ticket: 'ticket' };
      if (action === 'preview') return { plan: 'plan', title: 'beta', count: 1 };
      if (action === 'commit') return {
        operation: 'operation', to: { absolute: '/beta' }, moved: [{ fromName: 'alpha.jpg', toName: 'alpha.jpg' }], skipped: []
      };
      return { moved: [], skipped: [] };
    });
    setup(undefined, request);
    await screen.findByText('alpha.jpg');
    toggle();
    await screen.findByText('beta.jpg');
    const left = screen.getByRole('region', { name: '主窗格' });
    const right = screen.getByRole('region', { name: '副窗格' });
    const transfer = photoTransfer();
    fireEvent.dragStart(within(left).getByText('alpha.jpg').closest('.grid-card').querySelector('.grid-card-cover'), { dataTransfer: transfer });
    fireEvent.drop(right.querySelector('.folder-body'), { dataTransfer: transfer });
    const notice = await within(right).findByText('已移动 1 张到「beta」');
    const bar = notice.closest('.pane-move-notice');
    fireEvent.mouseEnter(bar);
    act(() => jest.advanceTimersByTime(10000));
    expect(within(right).getByText('已移动 1 张到「beta」')).toBeVisible();
    fireEvent.mouseLeave(bar);
    act(() => jest.advanceTimersByTime(10000));
    expect(within(right).queryByText('已移动 1 张到「beta」')).toBeNull();
  } finally {
    jest.useRealTimers();
  }
});

test('move feedback clears when switching folder and auto-dismisses undo after 4.5s', async () => {
  jest.useFakeTimers();
  try {
    const request = jest.fn(async ({ action }) => {
      if (action === 'begin') return { ticket: 'ticket' };
      if (action === 'preview') return { plan: 'plan', title: 'beta', count: 1 };
      if (action === 'commit') return {
        operation: 'op-1', to: { absolute: '/beta' }, moved: [{ fromName: 'alpha.jpg', toName: 'alpha.jpg' }], skipped: []
      };
      if (action === 'undo') return {
        operation: 'op-1', canUndo: false, to: { absolute: '/alpha' }, moved: [{ fromName: 'alpha.jpg', toName: 'alpha.jpg' }], skipped: []
      };
      return { moved: [], skipped: [] };
    });
    setup([folder('alpha'), folder('beta'), folder('gamma')], request);
    await screen.findByText('alpha.jpg');
    toggle();
    await screen.findByText('beta.jpg');
    const left = screen.getByRole('region', { name: '主窗格' });
    const right = screen.getByRole('region', { name: '副窗格' });
    const transfer = photoTransfer();
    fireEvent.dragStart(within(left).getByText('alpha.jpg').closest('.grid-card').querySelector('.grid-card-cover'), { dataTransfer: transfer });
    fireEvent.drop(right.querySelector('.folder-body'), { dataTransfer: transfer });
    await within(right).findByText('已移动 1 张到「beta」');

    fireEvent.click(within(right).getByRole('button', { name: '撤销' }));
    await within(right).findByText('已撤销 1 张');
    act(() => jest.advanceTimersByTime(4400));
    expect(within(right).getByText('已撤销 1 张')).toBeVisible();
    act(() => jest.advanceTimersByTime(200));
    expect(within(right).queryByText('已撤销 1 张')).toBeNull();

    // Drag again, then switch the right pane to another tab: notice clears immediately.
    const transfer2 = photoTransfer();
    fireEvent.dragStart(within(left).getByText('alpha.jpg').closest('.grid-card').querySelector('.grid-card-cover'), { dataTransfer: transfer2 });
    fireEvent.drop(right.querySelector('.folder-body'), { dataTransfer: transfer2 });
    await within(right).findByText('已移动 1 张到「beta」');
    fireEvent.mouseDown(right);
    clickTab('gamma');
    await waitFor(() => expect(within(right).queryByText('已移动 1 张到「beta」')).toBeNull());
  } finally {
    jest.useRealTimers();
  }
});

test('exceptional move feedback keeps notice but expires undo after 10s, then auto-dismisses after favorite retry', async () => {
  jest.useFakeTimers();
  try {
    const request = jest.fn(async ({ action }) => {
      if (action === 'begin') return { ticket: 'ticket' };
      if (action === 'preview') return { plan: 'plan', title: 'beta', count: 1 };
      if (action === 'commit') return {
        operation: 'op-fav', to: { absolute: '/beta' }, moved: [{ fromName: 'alpha.jpg', toName: 'alpha.jpg' }],
        skipped: [], favoritesPending: 1
      };
      if (action === 'retry-favorites') return { favoritesPending: 0 };
      return { moved: [], skipped: [] };
    });
    setup(undefined, request);
    await screen.findByText('alpha.jpg');
    toggle();
    await screen.findByText('beta.jpg');
    const left = screen.getByRole('region', { name: '主窗格' });
    const right = screen.getByRole('region', { name: '副窗格' });
    const transfer = photoTransfer();
    fireEvent.dragStart(within(left).getByText('alpha.jpg').closest('.grid-card').querySelector('.grid-card-cover'), { dataTransfer: transfer });
    fireEvent.drop(right.querySelector('.folder-body'), { dataTransfer: transfer });

    const status = await within(right).findByText('已移动 1 张到「beta」 · 1 张收藏待同步');
    expect(within(right).getByRole('button', { name: '撤销' })).toBeVisible();
    expect(within(right).getByRole('button', { name: '重试同步' })).toBeVisible();

    const bar = status.closest('.pane-move-notice');
    fireEvent.mouseEnter(bar);
    act(() => jest.advanceTimersByTime(10000));
    expect(within(right).getByRole('button', { name: '撤销' })).toBeVisible();
    fireEvent.mouseLeave(bar);
    act(() => jest.advanceTimersByTime(10000));

    // Undo button expired, but notice and retry button stay visible.
    expect(within(right).queryByRole('button', { name: '撤销' })).toBeNull();
    expect(within(right).getByRole('button', { name: '重试同步' })).toBeVisible();

    fireEvent.click(within(right).getByRole('button', { name: '重试同步' }));
    await waitFor(() => expect(within(right).queryByRole('button', { name: '重试同步' })).toBeNull());
    act(() => jest.advanceTimersByTime(4500));
    expect(within(right).queryByText(/已移动 1 张到「beta」/)).toBeNull();
  } finally {
    jest.useRealTimers();
  }
});


test('list drag carries the selection, refreshes both panes and leaves failed items selected', async () => {
  const photos = { alpha: ['a.jpg', 'b.jpg', 'c.jpg'], beta: ['beta.jpg'] };
  const request = jest.fn(async ({ action }) => {
    if (action === 'begin') return { ticket: 'from-list' };
    if (action === 'preview') return { plan: 'opposite-folder', count: 2, title: 'beta' };
    return { operation: 'op', moved: [{ fromName: 'a.jpg', toName: 'a.jpg' }],
      skipped: [{ name: 'b.jpg', error: '目标已有同名文件' }] };
  });
  const app = setup(undefined, request, photos);
  await screen.findByText('a.jpg');
  toggle();
  await screen.findByText('beta.jpg');
  const left = screen.getByRole('region', { name: '主窗格' });
  const right = screen.getByRole('region', { name: '副窗格' });
  fireEvent.click(screen.getByRole('button', { name: '列表视图' }));
  const a = within(left).getByText('a.jpg').closest('.folder-row');
  const b = within(left).getByText('b.jpg').closest('.folder-row');
  fireEvent.click(a, { metaKey: true });
  fireEvent.click(b, { metaKey: true });
  const upload = photoTransfer();
  fireEvent.dragStart(within(a).getByRole('button', { name: '拖出原图' }), { dataTransfer: upload });
  expect(window.electronAPI.send).toHaveBeenLastCalledWith(CHANNELS.DRAG_IMAGES, ['/alpha/a.jpg', '/alpha/b.jpg']);

  const dt = photoTransfer();
  fireEvent.dragStart(a, { dataTransfer: dt });
  fireEvent.dragOver(right.querySelector('.folder-body'), { dataTransfer: dt });
  await within(right).findByText('移动 2 张到「beta」');
  expect(request).toHaveBeenCalledWith(expect.objectContaining({
    action: 'begin', images: [
      { name: 'a.jpg', size: 16, mtimeMs: 10, ino: 20, dev: 1 },
      { name: 'b.jpg', size: 16, mtimeMs: 10, ino: 20, dev: 1 }
    ]
  }));
  fireEvent.drop(right.querySelector('.folder-body'), { dataTransfer: dt });
  await within(right).findByText(/已移动 1 张.*跳过 1 张/);
  photos.alpha = ['b.jpg', 'c.jpg'];
  photos.beta.push('a.jpg');
  app.emit(CHANNELS.IMAGES_MOVED, {
    from: { sourceId: 'alpha', relativePath: '', absolute: '/alpha', real: '/alpha' },
    to: { sourceId: 'beta', relativePath: '', absolute: '/beta', real: '/beta' },
    moved: [{ fromName: 'a.jpg', toName: 'a.jpg' }]
  });
  expect(await within(right).findByText('a.jpg')).toBeVisible();
  await waitFor(() => expect(within(left).queryByText('a.jpg')).toBeNull());
  expect(within(left).getByText('b.jpg').closest('.folder-row')).toHaveClass('selected');

  const reverse = photoTransfer();
  fireEvent.dragStart(within(right).getByText('beta.jpg').closest('.grid-card').querySelector('.grid-card-cover'), { dataTransfer: reverse });
  fireEvent.dragOver(left.querySelector('.folder-body'), { dataTransfer: reverse });
  await waitFor(() => expect(request).toHaveBeenCalledWith(expect.objectContaining({
    action: 'preview', directory: { sourceId: 'alpha', relativePath: '' }
  })));
});

test('a pending drop keeps its target through tab changes and a stale drag cannot commit', async () => {
  let finishPreview;
  const pendingPreview = new Promise(resolve => { finishPreview = resolve; });
  const request = jest.fn(async ({ action }) => {
    if (action === 'begin') return { ticket: 'one' };
    if (action === 'preview') return pendingPreview;
    return { moved: [], skipped: [] };
  });
  setup(undefined, request);
  await screen.findByText('alpha.jpg');
  toggle();
  await screen.findByText('beta.jpg');
  const right = screen.getByRole('region', { name: '副窗格' });
  const dt = photoTransfer();
  fireEvent.dragStart(screen.getByText('alpha.jpg').closest('.grid-card').querySelector('.grid-card-cover'), { dataTransfer: dt });
  fireEvent.drop(right.querySelector('.folder-body'), { dataTransfer: dt });
  fireEvent.focus(right);
  clickTab('gamma');
  await within(right).findByText('gamma.jpg');
  finishPreview({ plan: 'locked-beta', count: 1, title: 'beta' });
  await waitFor(() => expect(request).toHaveBeenCalledWith({ action: 'commit', ticket: 'one', plan: 'locked-beta' }));
  fireEvent.drop(right.querySelector('.folder-body'), { dataTransfer: dt });
  await within(right).findByText(/拖拽已过期/);
  expect(request.mock.calls.filter(([value]) => value.action === 'commit')).toHaveLength(1);
});

test('invalid regions and external drags do not commit; a target search stays in place', async () => {
  const request = jest.fn(async ({ action }) => {
    if (action === 'begin') return { ticket: 'ticket' };
    if (action === 'preview') return { plan: 'plan', title: 'beta', count: 1 };
    return { operation: 'undo', moved: [{ fromName: 'alpha.jpg', toName: 'alpha.jpg' }], skipped: [] };
  });
  setup(undefined, request);
  await screen.findByText('alpha.jpg');
  toggle();
  await screen.findByText('beta.jpg');
  const left = screen.getByRole('region', { name: '主窗格' });
  const right = screen.getByRole('region', { name: '副窗格' });
  const cover = within(left).getByText('alpha.jpg').closest('.grid-card').querySelector('.grid-card-cover');
  const body = right.querySelector('.folder-body');
  fireEvent.drop(body, { dataTransfer: { types: ['Files'], files: [] } });
  fireEvent.drop(body, { dataTransfer: { types: ['text/plain'], files: [] } });
  expect(request).not.toHaveBeenCalled();

  const invalid = photoTransfer();
  fireEvent.dragStart(cover, { dataTransfer: invalid });
  fireEvent.drop(right.querySelector('.page-header'), { dataTransfer: invalid });
  await within(right).findByText('只能移到对侧当前打开的普通文件夹');
  expect(request.mock.calls.filter(([value]) => value.action === 'commit')).toHaveLength(0);

  fireEvent.focus(right);
  fireEvent.keyDown(right, { metaKey: true, key: 'f' });
  const search = screen.getByRole('searchbox');
  fireEvent.change(search, { target: { value: 'beta' } });
  await within(right).findByText('1 个结果');
  const valid = photoTransfer();
  fireEvent.dragStart(cover, { dataTransfer: valid });
  fireEvent.drop(body, { dataTransfer: valid });
  await within(right).findByText(/不符合当前搜索/);
  expect(screen.getByRole('searchbox')).toHaveValue('beta');
});
