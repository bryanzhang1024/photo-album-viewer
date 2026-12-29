import { mockOrientationProbes, testImageUrl } from '../helpers/viewerOrientationMock';
import React from 'react';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import App from '../../src/ui/App';
import { openSidebarLibrary, useWideSidebar } from '../helpers/sidebarLibrary';

useWideSidebar();
import ImageViewer from '../../src/ui/components/ImageViewer';
import FolderPage from '../../src/ui/features/folder/FolderPage';
import RootsPage from '../../src/ui/features/roots/RootsPage';
import CosSetListPage from '../../src/ui/features/cos/CosSetListPage';
import { SINGLETON_WORKS_ID } from '../../src/common/cosWorks';

const SOURCE = { sourceId: 'src_a', label: 'A-库', rootPath: '/A' };

const EMPTY_DIR = {
  locator: { sourceId: 'src_a', relativePath: '', absolutePath: '/A' },
  facts: { childDirectoryCount: 0, directMediaCount: 0 },
  children: [],
  directMedia: [],
  approximate: { coverSamples: [] }
};

const MIXED_DIR = {
  locator: { sourceId: 'src_a', relativePath: '', absolutePath: '/A' },
  facts: { childDirectoryCount: 2, directMediaCount: 2 },
  children: [
    { name: 'b', ref: { sourceId: 'src_a', relativePath: 'b' }, status: 'ok', facts: { directMediaCount: 10, childDirectoryCount: 1 }, mtimeMs: 1, approximate: { coverSamples: [] } },
    { name: 'a', ref: { sourceId: 'src_a', relativePath: 'a' }, status: 'ok', facts: { directMediaCount: 3, childDirectoryCount: 5 }, mtimeMs: 9, approximate: { coverSamples: [] } }
  ],
  directMedia: [
    { name: 'z.jpg', relativePath: 'z.jpg', size: 300, mtimeMs: 5 },
    { name: 'y.jpg', relativePath: 'y.jpg', size: 100, mtimeMs: 2 }
  ],
  approximate: { coverSamples: [] }
};

function installMock(handler) {
  const calls = [];
  window.electronAPI = {
    platform: 'darwin',
    invoke: jest.fn(async (channel, ...args) => {
      calls.push([channel, ...args]);
      return handler(channel, args);
    })
  };
  if (!window.ResizeObserver) {
    window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  }
  return calls;
}

function baseHandler(channel) {
  if (channel === 'load-source-roots-v1') return { ok: true, data: { sources: [SOURCE] } };
  if (channel === 'get-directory-level-v1') return { ok: true, data: EMPTY_DIR };
  if (channel === 'list-directory-files-v1') return { success: true, files: [] };
  if (channel === 'load-favorites') return { folders: [], albums: [], images: [] };
  return { ok: true, data: {} };
}

describe('能力矩阵收尾', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    jest.restoreAllMocks();
  });

  test('R09 ⌘[ / ⌘] / ⌘↑ 真的改变当前位置', async () => {
    installMock(baseHandler);
    render(<App />);
    const sidebar = within(screen.getByLabelText('侧栏'));
    openSidebarLibrary();
    await sidebar.findByText('A-库');
    await userEvent.click(sidebar.getByText('A-库').closest('button'));
    await waitFor(() => expect(screen.getByRole('button', { name: '后退' })).toBeEnabled());

    fireEvent.keyDown(window, { key: '[', metaKey: true });
    await waitFor(() => expect(screen.getByText('文件夹', { selector: '.page-header-title-compact' })).toBeInTheDocument());

    fireEvent.keyDown(window, { key: ']', metaKey: true });
    await waitFor(() => expect(screen.getByRole('button', { name: '后退' })).toBeEnabled());

    fireEvent.keyDown(window, { key: 'ArrowUp', metaKey: true });
    await waitFor(() => expect(screen.getByText('文件夹', { selector: '.page-header-title-compact' })).toBeInTheDocument());
  });

  test('R04 每个标签各自前进后退，互不影响', async () => {
    const rootDir = {
      ...MIXED_DIR,
      facts: { childDirectoryCount: 1, directMediaCount: 0 },
      children: [{
        name: '子目录',
        ref: { sourceId: 'src_a', relativePath: '子目录' },
        status: 'ok',
        facts: { directMediaCount: 1, childDirectoryCount: 0 },
        mtimeMs: 1,
        approximate: { coverSamples: [] }
      }],
      directMedia: []
    };
    const childDir = {
      ...EMPTY_DIR,
      locator: { sourceId: 'src_a', relativePath: '子目录', absolutePath: '/A/子目录' },
      facts: { childDirectoryCount: 0, directMediaCount: 1 },
      directMedia: [{ name: 'x.jpg', relativePath: 'x.jpg', size: 100, mtimeMs: 1 }]
    };
    installMock((channel, args) => {
      if (channel === 'get-directory-level-v1') {
        const ref = args[0]?.ref;
        return { ok: true, data: ref?.relativePath === '子目录' ? childDir : rootDir };
      }
      return baseHandler(channel, args);
    });

    render(<App />);
    const sidebar = within(screen.getByLabelText('侧栏'));
    openSidebarLibrary();
    await sidebar.findByText('A-库');
    await userEvent.click(sidebar.getByText('A-库').closest('button'));

    await userEvent.click(screen.getByRole('button', { name: '新建标签页' }));
    expect(screen.getAllByRole('tab')).toHaveLength(2);

    // 第二个标签进入子目录
    await userEvent.click(await screen.findByText('子目录'));
    await waitFor(() => expect(screen.getByText('子目录', { selector: '.page-header-title-compact' })).toBeInTheDocument());

    // 回到第一个标签后退，只影响它自己
    await userEvent.click(screen.getAllByRole('tab')[0]);
    fireEvent.keyDown(window, { key: '[', metaKey: true });
    await waitFor(() => expect(screen.getByText('文件夹', { selector: '.page-header-title-compact' })).toBeInTheDocument());

    // 第二个标签仍在子目录
    await userEvent.click(screen.getAllByRole('tab')[1]);
    await waitFor(() => expect(screen.getByText('子目录', { selector: '.page-header-title-compact' })).toBeInTheDocument());
  });

  test('R10 列表四列各点三次：同列升→降→升', async () => {
    installMock((channel, args) => {
      if (channel === 'get-directory-level-v1') return { ok: true, data: MIXED_DIR };
      return baseHandler(channel, args);
    });
    const { container } = render(
      <FolderPage source={SOURCE} relativePath="" viewMode="list" onOpenFolder={jest.fn()} onOpenRoots={jest.fn()} />
    );
    await screen.findByText('a');

    const expectations = [
      { name: /名称/, sequence: ['descending', 'ascending', 'descending'] },
      { name: /图片 \/ 类型/, sequence: ['descending', 'ascending', 'descending'] },
      { name: /子文件夹 \/ 大小/, sequence: ['descending', 'ascending', 'descending'] },
      { name: /修改日期/, sequence: ['descending', 'ascending', 'descending'] }
    ];

    const rowNames = () => [...container.querySelectorAll('.folder-row .c-name span')]
      .map((el) => el.textContent);

    for (const expectation of expectations) {
      const header = screen.getByRole('columnheader', { name: expectation.name });
      for (const expected of expectation.sequence) {
        await userEvent.click(header);
        await waitFor(() => {
          expect(screen.getByRole('columnheader', { name: expectation.name })).toHaveAttribute('aria-sort', expected);
        });
      }
    }

    // 方向与字段一起写进本文件夹的记忆
    const stored = JSON.parse(window.localStorage.getItem('pav.sort.v1:src_a:'));
    expect(stored).toEqual({ field: 'mtimeMs', direction: 'descending'.replace('descending', 'desc') });

    // 真按行序验证一次：按图片数降序时 10 张的 b 在前
    await userEvent.click(screen.getByRole('columnheader', { name: /图片 \/ 类型/ }));
    await waitFor(() => expect(rowNames()[0]).toBe('b'));
    await userEvent.click(screen.getByRole('columnheader', { name: /图片 \/ 类型/ }));
    await waitFor(() => expect(rowNames()[0]).toBe('a'));

    expect(container.querySelectorAll('[role="columnheader"]')).toHaveLength(4);
  });

  test('R13 双页模式下前进按跨页步进', async () => {
    installMock(baseHandler);
    window.electronAPI.getLocalImageUrl = testImageUrl;
    const probe = mockOrientationProbes();
    try {
      const { container } = render(
        <ImageViewer
          images={[
            { path: '/A/1.jpg', name: '1.jpg' },
            { path: '/A/2.jpg', name: '2.jpg' },
            { path: '/A/3.jpg', name: '3.jpg' },
            { path: '/A/4.jpg', name: '4.jpg' }
          ]}
          initialIndex={0}
          title="套图"
          albumPath="/A"
          albumName="套图"
          onClose={jest.fn()}
        />
      );

      await userEvent.keyboard('v');
      await probe.complete('1.jpg', '2.jpg', '3.jpg', '4.jpg');
      expect(screen.getAllByText(/1–2 \/ 4/).length).toBeGreaterThan(0);
      await userEvent.keyboard('{ArrowRight}');
      await waitFor(() => expect(screen.getAllByText(/3–4 \/ 4/).length).toBeGreaterThan(0));
      expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    } finally {
      probe.restore();
    }
  });

  test('R16 全屏按钮调用系统全屏并在再次点击时退出', async () => {
    let fullscreenChanged;
    let fullscreen = false;
    installMock((channel, ...args) => {
      if (channel === 'get-window-fullscreen') return fullscreen;
      if (channel === 'toggle-window-fullscreen') {
        fullscreen = !fullscreen;
        fullscreenChanged(fullscreen);
        return undefined;
      }
      return baseHandler(channel, ...args);
    });
    window.electronAPI.on = (channel, listener) => {
      if (channel === 'window-fullscreen-changed') fullscreenChanged = listener;
      return () => {};
    };
    render(<ImageViewer images={[{ path: '/A/1.jpg', name: '1.jpg' }]} />);
    await userEvent.keyboard('t');
    const button = screen.getByRole('button', { name: '全屏' });
    expect(button).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'false');
  });

  test('R26 主题、自动旋转竖图、缩放步长都按设置执行', async () => {
    window.localStorage.setItem('photoViewerSettings', JSON.stringify({
      theme: 'light',
      autoRotateVerticalImages: true,
      zoomStep: 0.5
    }));
    installMock(baseHandler);

    render(<App />);
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'));

    const { container, unmount } = render(
      <ImageViewer
        images={[{ path: '/A/1.jpg', name: '1.jpg' }]}
        initialIndex={0}
        title="套图"
        albumPath="/A"
        albumName="套图"
        onClose={jest.fn()}
      />
    );

    const image = container.querySelector('.viewer-image');
    Object.defineProperty(image, 'naturalWidth', { value: 800, configurable: true });
    Object.defineProperty(image, 'naturalHeight', { value: 1600, configurable: true });
    fireEvent.load(image);
    await waitFor(() => expect(image.style.transform).toContain('rotate(90deg)'));

    await userEvent.keyboard('t');
    await userEvent.click(screen.getByRole('button', { name: '放大' }));
    expect(screen.getByText(/150%/)).toBeInTheDocument();
    unmount();
    window.localStorage.clear();
  });

  test('R28 来源读失败只在页脚提示，重试会再次请求', async () => {
    let attempts = 0;
    installMock((channel) => {
      if (channel === 'get-directory-level-v1') {
        attempts += 1;
        if (attempts === 1) throw new Error('外接盘未挂载');
        return { ok: true, data: EMPTY_DIR };
      }
      return baseHandler(channel);
    });

    render(<RootsPage sources={[SOURCE]} onOpenLocation={jest.fn()} onOpenFolder={jest.fn()} />);
    expect(await screen.findByText('1 个位置读不到')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(attempts).toBeGreaterThan(1));
    await waitFor(() => expect(screen.queryByText('1 个位置读不到')).not.toBeInTheDocument());
  });

  test('按原作的其他原作卡片打开单套原作分组，并沿原路径打开与返回套图列表', async () => {
    const rareWorks = [
      { id: 'work:冷门原作 A', name: '冷门原作 A', setCount: 1 },
      { id: 'work:冷门原作 B', name: '冷门原作 B', setCount: 1 }
    ];
    const calls = installMock((channel, [options]) => {
      if (channel === 'cos-get-status') return { summary: { setCount: 1 }, roots: [{ id: 'root', status: 'online' }] };
      if (channel === 'cos-list-works') {
        const items = options.singletonWorksOnly ? rareWorks : [
          { id: SINGLETON_WORKS_ID, name: '其他原作', workCount: 2, setCount: 1 }
        ];
        return { items, total: items.length };
      }
      if (channel === 'cos-list-sets') return { items: [{ id: 'rare-set', displayName: '冷门套图' }], total: 1 };
      return baseHandler(channel);
    });

    render(<App />);
    const sidebar = within(screen.getByLabelText('侧栏'));
    openSidebarLibrary();
    await userEvent.click(await sidebar.findByRole('button', { name: '按原作' }));
    expect(await screen.findByText('2 部 · 1 套')).toBeInTheDocument();
    expect(calls).toContainEqual(['cos-list-works', expect.objectContaining({ groupSingletons: true })]);
    await userEvent.click(screen.getByText('其他原作'));
    await userEvent.click(await screen.findByText('冷门原作 A'));
    expect(await screen.findByText('冷门套图')).toBeInTheDocument();
    expect(calls).toContainEqual(['cos-list-sets', expect.objectContaining({ workId: 'work:冷门原作 A' })]);
    await userEvent.click(screen.getByRole('button', { name: '其他原作' }));
    expect(await screen.findByText('冷门原作 B')).toBeInTheDocument();
    expect(calls).toContainEqual(['cos-list-works', expect.objectContaining({ singletonWorksOnly: true })]);
    const breadcrumbs = within(screen.getByRole('navigation', { name: '面包屑' }));
    await userEvent.click(breadcrumbs.getByRole('button', { name: '按原作' }));
    expect(await screen.findByText('2 部 · 1 套')).toBeInTheDocument();
  });

  test('最近添加的封面进入视口才请求，失败后仍可打开套图', async () => {
    const observers = new Map();
    const originalObserver = window.IntersectionObserver;
    window.IntersectionObserver = class {
      constructor(callback) { this.callback = callback; }
      observe(target) { observers.set(target, this.callback); }
      disconnect() {}
    };
    try {
      const calls = installMock((channel) => {
        if (channel === 'cos-get-status') return { summary: { setCount: 2, imageCount: 2, characterCount: 0, coserCount: 0 }, roots: [{ id: 'root', status: 'online' }] };
        if (channel === 'cos-list-sets') return { items: [{ id: 'first-recent', displayName: '第一套' }, {
          id: 'lazy-recent', displayName: '按需封面的套图', coverMediaId: 'lazy-recent-cover'
        }] };
        if (channel === 'cos-get-media-thumbnail') throw new Error('cover unavailable');
        return { items: [] };
      });
      const navigate = jest.fn();
      render(<CosSetListPage recentOnly onOpenSet={navigate} />);
      const card = (await screen.findByText('按需封面的套图')).closest('.grid-card');
      const cover = card.querySelector('.grid-card-cover');
      const request = ['cos-get-media-thumbnail', 'lazy-recent-cover'];
      expect(calls).not.toContainEqual(request);
      const notify = observers.get(cover);
      expect(notify).toBeDefined();
      act(() => notify([{ target: cover, isIntersecting: false }]));
      expect(calls).not.toContainEqual(request);
      await act(async () => notify([{ target: cover, isIntersecting: true }]));
      expect(calls).toContainEqual(request);
      expect(card.querySelector('.thumb-empty')).toBeInTheDocument();
      fireEvent.click(card);
      expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ id: 'lazy-recent' }),
        expect.objectContaining({ viewKind: 'recent' }));
    } finally {
      window.IntersectionObserver = originalObserver;
    }
  });

  test('图库统计仅在管理详情显示', async () => {
    installMock((channel) => {
      if (channel === 'cos-get-status') {
        return {
          summary: { setCount: 9591, imageCount: 409017, characterCount: 1341, coserCount: 647 },
          roots: [{ id: 'root:1', label: '300-Cos套图库', status: 'online', path: '/Volumes/1TB/Collection/300-Cos套图库' }],
          indexing: false
        };
      }
      if (channel === 'cos-list-sets') return { items: [] };
      if (channel === 'cos-list-characters') return { items: [] };
      if (channel === 'cos-list-cosers') return { items: [] };
      return baseHandler(channel);
    });

    render(<CosSetListPage />);
    expect(await screen.findByText('还没有套图')).toBeVisible();
    expect(screen.queryByText(/9,591 套/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '图库状态' }));
    expect(screen.getByText('9,591 套 · 409,017 张图片')).toBeVisible();
  });
});
