import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from '../../src/ui/App';
import CHANNELS from '../../src/common/ipc-channels';
import { mockConfirmDialog } from '../helpers/confirmDialogMock';

const sources = ['alpha', 'beta', 'gamma'].map(id => ({ sourceId: id, label: id, rootPath: '/' + id }));
const folder = sourceId => ({ kind: 'folder', sourceId, relativePath: '' });

function setup(entries = sources.map(source => folder(source.sourceId))) {
  localStorage.setItem('pav.tabs.v1', JSON.stringify({
    version: 1, activeIndex: 0, tabs: entries.map(location => ({ history: [location], historyIndex: 0 }))
  }));
  const listeners = new Map();
  const invoke = jest.fn(async (channel, request) => {
    if (channel === CHANNELS.LOAD_SOURCE_ROOTS_V1) return { ok: true, data: { sources } };
    if (channel === CHANNELS.GET_DIRECTORY_LEVEL_V1) {
      const { sourceId, relativePath } = request.ref;
      const name = sourceId + (relativePath ? '-' + relativePath : '') + '.jpg';
      return { ok: true, data: { status: 'ready', directMedia: [{ name, relativePath: [relativePath, name].filter(Boolean).join('/'), size: 16 }],
        children: relativePath ? [] : ['one', 'two'].map(name => ({ name, ref: { relativePath: name } })),
        facts: { childDirectoryCount: relativePath ? 0 : 2, directMediaCount: 1 } } };
    }
    if (channel === CHANNELS.LOAD_FAVORITES) return { folders: [], albums: [], images: [] };
    if (channel === CHANNELS.LIST_DIRECTORY_FILES_V1) return { success: true, files: [] };
    return { ok: true, success: true, count: 1 };
  });
  window.electronAPI = {
    invoke,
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
