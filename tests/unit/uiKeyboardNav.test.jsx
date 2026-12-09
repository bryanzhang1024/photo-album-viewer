import { mockConfirmDialog } from '../helpers/confirmDialogMock';
import React from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';

import FolderPage from '../../src/ui/features/folder/FolderPage';

const SOURCE = { sourceId: 'src_a', label: 'A-库', rootPath: '/A' };

const SNAPSHOT = {
  locator: { sourceId: 'src_a', relativePath: '', absolutePath: '/A' },
  facts: { childDirectoryCount: 1, directMediaCount: 2 },
  children: [{
    name: 'a-文件夹',
    ref: { sourceId: 'src_a', relativePath: 'a-文件夹' },
    status: 'ok',
    facts: { directMediaCount: 0, childDirectoryCount: 0 },
    mtimeMs: 1,
    approximate: { coverSamples: [] }
  }],
  directMedia: [
    { name: 'b.jpg', relativePath: 'b.jpg', size: 1024, mtimeMs: 2 },
    { name: 'c.jpg', relativePath: 'c.jpg', size: 2048, mtimeMs: 3 }
  ],
  approximate: { coverSamples: [] }
};

function install(snapshot = SNAPSHOT, siblingPaths = null) {
  const calls = [];
  if (siblingPaths) localStorage.setItem('pav.sort.v1:src_a:', JSON.stringify({ field: 'mtimeMs', direction: 'asc' }));
  window.electronAPI = {
    platform: 'darwin',
    invoke: jest.fn(async (channel, payload) => {
      calls.push(channel);
      if (channel === 'get-directory-level-v1') {
        const data = siblingPaths && !payload.ref.relativePath
          ? { ...SNAPSHOT, children: siblingPaths.map((relativePath, index) => ({ ref: { relativePath }, name: relativePath, mtimeMs: index })) }
          : snapshot;
        return { ok: true, data };
      }
      if (channel === 'list-directory-files-v1') return { success: true, files: [] };
      if (channel === 'load-favorites') return { folders: [], albums: [], images: [] };
      if (channel === 'save-favorites') return { success: true };
      return { ok: true, success: true, data: {} };
    })
  };
  if (!window.ResizeObserver) {
    window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  }
  return calls;
}

function renderList(extra = {}) {
  return render(
    <FolderPage
      source={SOURCE}
      relativePath=""
      viewMode="list"
      onOpenFolder={jest.fn()}
      onOpenRoots={jest.fn()}
      {...extra}
    />
  );
}

const selectedName = (container) => container.querySelector('.folder-row.selected .c-name span')?.textContent;

describe('P2 列表键盘导航与单键', () => {
  beforeEach(() => window.localStorage.clear());

  test('方向键移动选中、Home/End 跳首尾；Esc 不再由本页清选中（交给 App 退层）', async () => {
    install();
    const { container } = renderList();
    await screen.findByText('a-文件夹');

    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await waitFor(() => expect(selectedName(container)).toBe('a-文件夹'));

    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await waitFor(() => expect(selectedName(container)).toBe('b.jpg'));

    fireEvent.keyDown(window, { key: 'End' });
    await waitFor(() => expect(selectedName(container)).toBe('c.jpg'));

    fireEvent.keyDown(window, { key: 'Home' });
    await waitFor(() => expect(selectedName(container)).toBe('a-文件夹'));

    // B 方案：Esc 只退层，选中态随换页消失，不由页面清空。
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(selectedName(container)).toBe('a-文件夹'));
  });

  test('Enter 打开选中项：文件夹进入目录', async () => {
    install();
    const onOpenFolder = jest.fn();
    renderList({ onOpenFolder });
    await screen.findByText('a-文件夹');

    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => expect(onOpenFolder).toHaveBeenCalledWith('a-文件夹'));
  });

  test('列表单键：C 收藏、O 在 Finder 显示、⌘⌫ 移到废纸篓', async () => {
    const calls = install();
    const confirm = mockConfirmDialog().mockResolvedValue(true);
    renderList();
    await screen.findByText('a-文件夹');

    // 选中第二行（b.jpg）
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await screen.findByText('b.jpg');

    fireEvent.keyDown(window, { key: 'c' });
    await waitFor(() => expect(calls).toContain('save-favorites'));

    fireEvent.keyDown(window, { key: 'o' });
    await waitFor(() => expect(calls).toContain('show-in-folder'));

    fireEvent.keyDown(window, { key: 'Backspace' });
    fireEvent.keyDown(window, { key: 'Delete', repeat: true });
    fireEvent.keyDown(window, { key: 'Backspace', metaKey: true, repeat: true });
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Backspace', metaKey: true });
    await waitFor(() => expect(calls).toContain('trash-image'));
  });

  test('左右方向键也能移动选中；网格里同样可用', async () => {
    install();
    const { container } = renderList();
    await screen.findByText('a-文件夹');

    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => expect(selectedName(container)).toBe('a-文件夹'));
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => expect(selectedName(container)).toBe('b.jpg'));
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    await waitFor(() => expect(selectedName(container)).toBe('a-文件夹'));
  });

  test('R 随机打开当前文件夹的一张图', async () => {
    install();
    jest.spyOn(Math, 'random').mockReturnValue(0);
    renderList();
    await screen.findByText('a-文件夹');

    fireEvent.keyDown(window, { key: 'r' });
    await waitFor(() => expect(screen.getByRole('dialog', { name: '大图查看器' })).toBeInTheDocument());
    Math.random.mockRestore();
  });

  test('输入框内方向键/单键不触发列表导航', async () => {
    install();
    const { container } = renderList();
    await screen.findByText('a-文件夹');

    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'c' });
    expect(container.querySelector('.folder-row.selected')).toBeNull();
    input.remove();
  });
});

const ALBUM_SNAPSHOT = {
  locator: { sourceId: 'src_a', relativePath: '当前套', absolutePath: '/A/当前套' },
  facts: { childDirectoryCount: 0, directMediaCount: 2 },
  children: [],
  directMedia: [
    { name: 'b.jpg', relativePath: 'b.jpg', size: 1024, mtimeMs: 2 },
    { name: 'c.jpg', relativePath: 'c.jpg', size: 2048, mtimeMs: 3 }
  ],
  approximate: { coverSamples: [] }
};

describe('P2 套图界面左右键切上一套/下一套', () => {
  test('←/→ 切相邻套图，不移动选中', async () => {
    install(ALBUM_SNAPSHOT, ['上一套', '当前套', '下一套']);
    const onOpenFolder = jest.fn();
    render(
      <FolderPage
        source={SOURCE}
        relativePath="当前套"
        viewMode="grid"
        onOpenFolder={onOpenFolder}
        onOpenRoots={jest.fn()}
      />
    );
    const first = (await screen.findByText('b.jpg')).closest('.grid-card');
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(first).toHaveClass('selected');

    fireEvent.keyDown(window, { key: 'ArrowRight', altKey: true });
    await waitFor(() => expect(onOpenFolder).toHaveBeenCalledWith('下一套'));

    fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
    await waitFor(() => expect(onOpenFolder).toHaveBeenCalledWith('上一套'));
    expect(first).toHaveClass('selected');
  });

  test.each([
    ['首套', ['当前套', '下一套'], 'End', 'ArrowLeft', 'c.jpg'],
    ['尾套', ['上一套', '当前套'], 'Home', 'ArrowRight', 'b.jpg']
  ])('%s的外侧方向键不翻套，也不移动现有高亮', async (_edge, siblings, jump, arrow, name) => {
    install(ALBUM_SNAPSHOT, siblings);
    const onOpenFolder = jest.fn();
    renderList({ relativePath: '当前套', viewMode: 'grid', onOpenFolder });
    const other = (await screen.findByText(name)).closest('.grid-card');
    fireEvent.keyDown(window, { key: jump });
    expect(other).toHaveClass('selected');
    expect(fireEvent.keyDown(window, { key: arrow, altKey: true })).toBe(false);
    expect(other).toHaveClass('selected');
    expect(onOpenFolder).not.toHaveBeenCalled();
  });
});

describe('P2 网格键盘导航', () => {
  beforeEach(() => window.localStorage.clear());

  test('方向键在网格里移动选中，Enter 打开图片进查看器', async () => {
    install();
    const { container } = render(
      <FolderPage
        source={SOURCE}
        relativePath=""
        viewMode="grid"
        onOpenFolder={jest.fn()}
        onOpenRoots={jest.fn()}
      />
    );
    await screen.findByText('b.jpg');

    fireEvent.keyDown(window, { key: 'ArrowDown' }); // 选中文件夹
    fireEvent.keyDown(window, { key: 'ArrowDown' }); // 选中第一张图片
    await waitFor(() => expect(container.querySelector('.grid-card.selected')).toBeTruthy());

    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => expect(screen.getByRole('dialog', { name: '大图查看器' })).toBeInTheDocument());
  });
});


test('网格 ↓ 按视觉列数移动，Space 预览，退出后高亮最后看的图片', async () => {
  install();
  const { container } = renderList({ viewMode: 'grid' });
  await screen.findByText('b.jpg');
  fireEvent.keyDown(window, { key: 'Home' });
  fireEvent.keyDown(window, { key: 'ArrowDown' });
  expect(container.querySelector('.grid-card.selected')).toHaveTextContent('c.jpg');
  fireEvent.keyDown(window, { key: ' ' });
  const viewer = screen.getByRole('dialog', { name: '大图查看器' });
  expect(viewer).toHaveTextContent('c.jpg');
  fireEvent.keyDown(viewer, { key: 'ArrowLeft' });
  fireEvent.keyDown(viewer, { key: ' ' });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(container.querySelector('.grid-card.selected')).toHaveTextContent('b.jpg');
});


test.each(['empty', 'offline'])('外部更新变为 %s，恢复后键盘可选中、复制与预览新图片', async (change) => {
  const single = { ...ALBUM_SNAPSHOT, directMedia: [ALBUM_SNAPSHOT.directMedia[0]] };
  let snapshot = single;
  install(single);
  const invoke = window.electronAPI.invoke.getMockImplementation();
  window.electronAPI.invoke.mockImplementation((channel) => {
    if (channel === 'get-directory-level-v1') {
      return snapshot ? Promise.resolve({ ok: true, data: snapshot }) : Promise.reject(new Error('位置未连接'));
    }
    return invoke(channel);
  });
  let directoryChanged;
  window.electronAPI.on = (channel, listener) => {
    if (channel === 'directory-changed-v1') directoryChanged = listener;
    return () => {};
  };
  const { container } = renderList({ viewMode: 'grid' });
  fireEvent.click((await screen.findByText('b.jpg')).closest('.grid-card'));
  expect(screen.getByRole('dialog')).toHaveTextContent('b.jpg');

  const [, watch] = window.electronAPI.invoke.mock.calls.find(([channel, request]) => channel === 'watch-directory-v1' && request.ref);
  const changed = { ...watch.ref, paneId: watch.paneId, generation: watch.generation };
  snapshot = change === 'empty' ? { ...single, directMedia: [] } : null;
  await act(async () => directoryChanged(changed));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

  snapshot = { ...single, directMedia: [ALBUM_SNAPSHOT.directMedia[1]] };
  await act(async () => directoryChanged(changed));
  const card = (await screen.findByText('c.jpg')).closest('.grid-card');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  const grid = screen.getByLabelText('文件网格');
  fireEvent.keyDown(grid, { key: 'Home' });
  expect(card).toHaveClass('selected');
  fireEvent.copy(grid);
  expect(window.electronAPI.invoke).toHaveBeenCalledWith('copy-images-to-clipboard', ['/A/c.jpg']);
  fireEvent.keyDown(container.querySelector('.image-selection-grid'), { key: ' ' });
  expect(screen.getByRole('dialog')).toHaveTextContent('c.jpg');
});
