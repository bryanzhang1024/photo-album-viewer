import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import App from '../../src/ui/App';
import FolderPage from '../../src/ui/features/folder/FolderPage';
import { setFolderSort } from '../../src/ui/data/prefs';

const source = { sourceId: 'src', rootPath: '/fixture', label: '照片来源' };
const parent = 'weibo';
const archive = 'weibo/归档';
const album = 'weibo/相簿';
const mixed = 'weibo/混合';
const empty = 'weibo/空目录';
const previous = () => screen.getByRole('button', { name: '上一个文件夹' });
const next = () => screen.getByRole('button', { name: '下一个文件夹' });
const at = (position) => within(document.querySelector('.album-nav')).getByText(position);
const key = (value, options = {}, target = window) => fireEvent.keyDown(target, { key: value, ...options });

function child(relativePath, directMediaCount, childDirectoryCount, mtimeMs) {
  return {
    name: relativePath.split('/').at(-1), ref: { sourceId: source.sourceId, relativePath },
    facts: { directMediaCount, childDirectoryCount }, mtimeMs
  };
}

function level(children = [], paths = []) {
  return {
    children, directMedia: paths.map(relativePath => ({ name: relativePath.split('/').at(-1), relativePath })),
    facts: { childDirectoryCount: children.length, directMediaCount: paths.length }
  };
}

function install() {
  const levels = new Map([
    ['', level([child(parent, 0, 4, 4), child('other', 0, 0, 1)])],
    [parent, level([child(empty, 0, 0, 1), child(album, 2, 0, 3), child(mixed, 1, 1, 2), child(archive, 0, 1, 4)])],
    [archive, level([child(archive + '/旧照片', 1, 0, 1)])],
    [album, level([], [album + '/first.jpg', album + '/second.jpg'])],
    [mixed, level([child(mixed + '/子目录', 0, 0, 1)], [mixed + '/cover.jpg'])],
    [empty, level()]
  ]);
  const listeners = new Map();
  const invoke = jest.fn(async (channel, payload) => {
    if (channel === 'load-source-roots-v1') return { ok: true, data: { sources: [source] } };
    if (channel === 'get-directory-level-v1') {
      const { sourceId, relativePath } = payload.ref;
      const data = await levels.get(sourceId === source.sourceId ? relativePath : `${sourceId}:${relativePath}`);
      return { ok: Boolean(data), data };
    }
    if (channel === 'list-directory-files-v1') return { success: true, files: [] };
    if (channel === 'load-favorites') return { folders: [], albums: [], images: [] };
    return { ok: true, data: {} };
  });
  window.electronAPI = {
    platform: 'darwin', invoke,
    on: (channel, listener) => {
      listeners.set(channel, listener);
      return () => { if (listeners.get(channel) === listener) listeners.delete(channel); };
    }
  };
  const reads = () => invoke.mock.calls
    .filter(([channel]) => channel === 'get-directory-level-v1')
    .map(([, payload]) => payload.ref.relativePath);
  const command = (name) => act(() => listeners.get('menu-command')?.({ command: name }));
  return { invoke, levels, reads, command };
}

function startAt(relativePath, siblings) {
  localStorage.setItem('pav.tabs.v1', JSON.stringify({
    tabs: [{ history: [{ kind: 'folder', sourceId: source.sourceId, relativePath, siblings }], historyIndex: 0 }],
    activeIndex: 0
  }));
  return render(<App />);
}

function current(path) {
  expect(screen.getByRole('tab', { name: path.split('/').at(-1) })).toHaveAttribute('aria-selected', 'true');
}

beforeEach(() => localStorage.clear());

test('按父级保存的排序从纯照片切到归档再切回，并可继续切到混合和空目录', async () => {
  const { invoke, reads, command } = install();
  setFolderSort(source.sourceId, parent, { field: 'mtimeMs', direction: 'desc' });
  startAt(album);
  await screen.findByText('first.jpg');
  expect(at('2 / 4')).toBeVisible();
  const parentReads = reads().filter(path => path === parent).length;
  expect(parentReads).toBeGreaterThan(0);
  expect(invoke.mock.calls.filter(([channel]) => channel === 'watch-directory-v1')
    .map(([, payload]) => payload.ref?.relativePath).filter(Boolean)).toEqual([album]);
  expect(previous()).toBeEnabled();
  expect(next()).toBeEnabled();

  key('A');
  await screen.findByText('旧照片');
  current(archive);
  expect(at('1 / 4')).toBeVisible();
  expect(previous()).toBeDisabled();
  key('ArrowLeft', { altKey: true });
  current(archive);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('update-app-menu',
    expect.objectContaining({ kind: 'folder', previousSet: false, nextSet: true })));

  key('ArrowRight', { altKey: true });
  await screen.findByText('first.jpg');
  current(album);
  key('d', { repeat: true });
  current(album);
  fireEvent.click(next());
  await screen.findByText('cover.jpg');
  expect(at('3 / 4')).toBeVisible();
  await act(async () => command('next-set'));
  current(empty);
  expect(at('4 / 4')).toBeVisible();
  expect(next()).toBeDisabled();
  command('next-set');
  current(empty);
  expect(reads().filter(path => path === parent)).toHaveLength(parentReads);

  await act(async () => key('[', { metaKey: true }));
  current(mixed);
  await act(async () => key(']', { metaKey: true }));
  current(empty);
  key('ArrowUp', { metaKey: true });
  current(parent);
  await waitFor(() => expect(at('2 / 2')).toBeVisible());
  await act(async () => key('Escape'));
  current(source.label);
  expect(screen.queryByRole('button', { name: '下一个文件夹' })).not.toBeInTheDocument();
});

test('从过滤过的父页进入，仍带上所有子文件夹；点中间面包屑不带错名单', async () => {
  install();
  setFolderSort(source.sourceId, parent, { field: 'imageCount', direction: 'desc' });
  const onOpenFolder = jest.fn();
  const page = (relativePath, siblings) => <FolderPage key={relativePath} source={source}
    relativePath={relativePath} siblings={siblings} searchQuery={relativePath === parent ? '相簿' : ''}
    viewMode="grid" onOpenFolder={onOpenFolder} />;
  const { rerender } = render(page(parent));
  fireEvent.click(await screen.findByText('相簿'));
  expect(onOpenFolder).toHaveBeenLastCalledWith(album, { siblings: [album, mixed, empty, archive] });
  rerender(page(album, [album, mixed, empty, archive]));
  await screen.findByText('first.jpg');
  const crumb = screen.getByRole('button', { name: parent });
  fireEvent.click(crumb);
  expect(onOpenFolder).toHaveBeenLastCalledWith(parent, { siblings: null });
});

test('显式刷新重新解析失效名单；找不到当前目录时不误跳到第一个', async () => {
  const { levels, reads, command } = install();
  startAt(album, [album, mixed]);
  await screen.findByText('first.jpg');
  expect(at('1 / 2')).toBeVisible();
  expect(reads()).not.toContain(parent);
  let finishCurrentRefresh;
  const currentLevel = levels.get(album);
  levels.set(album, new Promise(resolve => { finishCurrentRefresh = resolve; }));
  await act(async () => command('refresh'));
  expect(reads()).not.toContain(parent);
  levels.set(parent, level([child(empty, 0, 0, 0)]));
  await act(async () => finishCurrentRefresh(currentLevel));
  expect(reads()).toContain(parent);
  expect(screen.queryByRole('button', { name: '下一个文件夹' })).not.toBeInTheDocument();
  key('d');
  key('ArrowRight', { altKey: true });
  command('next-set');
  current(album);
});

test('入口名单缺当前项且父级读取失败时，不会跳到名单第一项', async () => {
  const { levels, reads, command } = install();
  levels.delete(parent);
  startAt(album, [mixed]);
  await screen.findByText('first.jpg');
  expect(reads()).toContain(parent);
  expect(screen.queryByRole('button', { name: '下一个文件夹' })).not.toBeInTheDocument();
  key('ArrowRight', { altKey: true });
  command('next-set');
  current(album);
});

test('迟到的父级快照不会给已经切换的目录挂上旧名单', async () => {
  const { levels, reads } = install();
  let resolveParent;
  levels.set(parent, new Promise(resolve => { resolveParent = resolve; }));
  const page = relativePath => <FolderPage source={source} relativePath={relativePath}
    viewMode="grid" onOpenFolder={jest.fn()} />;
  const { rerender } = render(page(album));
  await screen.findByText('first.jpg');
  expect(reads()).toContain(parent);
  levels.set('other', level());
  rerender(page('other'));
  await act(async () => resolveParent(level([child(album, 2, 0, 1), child(mixed, 1, 1, 2)])));
  expect(at('1 / 2')).toBeVisible();
  expect(previous()).toBeDisabled();
  expect(next()).toBeEnabled();
});

test('输入、输入法、右键菜单、弹窗和弹层不切目录，大图中的 A/D 只翻图', async () => {
  const { command } = install();
  startAt(album, [archive, album, mixed]);
  const photo = await screen.findByText('first.jpg');
  const trySwitch = (target = window) => {
    key('A', {}, target);
    key('d', {}, target);
    key('ArrowRight', { altKey: true }, target);
    command('next-set');
    current(album);
  };

  const input = document.createElement('input');
  document.body.appendChild(input);
  try {
    input.focus();
    trySwitch(input);
  } finally { input.remove(); }
  for (const modifiers of [{ isComposing: true }, { keyCode: 229 }, { shiftKey: true }, { altKey: true }, { metaKey: true }, { ctrlKey: true }]) {
    key('d', modifiers);
    current(album);
  }

  fireEvent.contextMenu(photo.closest('.grid-card'));
  expect(screen.getByRole('menu')).toBeVisible();
  trySwitch();
  key('Escape');

  for (const overlayType of ['dialog', 'header-popover-panel']) {
    const overlay = document.createElement('div');
    if (overlayType === 'dialog') overlay.setAttribute('role', overlayType);
    else overlay.className = overlayType;
    document.body.appendChild(overlay);
    try { trySwitch(); } finally { overlay.remove(); }
  }
  fireEvent.click(photo.closest('.grid-card').querySelector('.grid-card-cover'));
  const viewer = within(await screen.findByRole('dialog', { name: '大图查看器' }));
  key('ArrowRight', { altKey: true });
  command('next-set');
  key('d');
  expect(viewer.getByAltText('second.jpg')).toBeInTheDocument();
  key('a');
  expect(viewer.getByAltText('first.jpg')).toBeInTheDocument();
  current(album);
});

test('切换来源后，即使相对路径一样，也不使用迟到的父级快照', async () => {
  const { levels } = install();
  const otherSource = { ...source, sourceId: 'src2', rootPath: '/second-fixture' };
  let resolveParent;
  levels.set(parent, new Promise(resolve => { resolveParent = resolve; }));
  levels.set(`${otherSource.sourceId}:${album}`, levels.get(album));
  levels.set(`${otherSource.sourceId}:${parent}`, level([child(album, 2, 0, 1)]));
  const page = (directorySource) => <FolderPage source={directorySource}
    relativePath={album} viewMode="grid" onOpenFolder={jest.fn()} />;
  const { rerender } = render(page(source));
  await screen.findByText('first.jpg');
  rerender(page(otherSource));
  await screen.findByText('1 / 1');
  await act(async () => resolveParent(level([child(album, 2, 0, 1), child(mixed, 1, 1, 2)])));
  expect(at('1 / 1')).toBeVisible();
  expect(next()).toBeDisabled();
});

test.each([
  ['imageCount', 'asc'], ['imageCount', 'desc'], ['childCount', 'asc'], ['childCount', 'desc']
])('父级按 %s %s 排序，未知计数不当成零', async (field, direction) => {
  const { levels } = install();
  levels.set(parent, level([child(mixed, undefined, undefined, 3), child(album, 2, 2, 2), child(empty, 0, 0, 1)]));
  setFolderSort(source.sourceId, parent, { field, direction });
  startAt(album);
  await screen.findByText(direction === 'asc' ? '2 / 3' : '1 / 3');
  key('D');
  await screen.findByText(direction === 'asc' ? '3 / 3' : '2 / 3');
  current(direction === 'asc' ? mixed : empty);
});
