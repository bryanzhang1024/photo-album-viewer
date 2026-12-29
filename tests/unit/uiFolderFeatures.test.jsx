import { mockConfirmDialog } from '../helpers/confirmDialogMock';
import React from 'react';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import FolderPage from '../../src/ui/features/folder/FolderPage';
import GridCard from '../../src/ui/features/folder/GridCard';
import { setFolderSort } from '../../src/ui/data/prefs';
import { saveSettings } from '../../src/ui/data/settings';

const SOURCE = { sourceId: 'src_a', label: 'A-库', rootPath: '/A' };

function snapshot({ folders = [], images = [] } = {}) {
  return {
    locator: { sourceId: 'src_a', relativePath: '', absolutePath: '/A' },
    facts: { childDirectoryCount: folders.length, directMediaCount: images.length },
    children: folders.map((name, index) => ({
      name,
      ref: { sourceId: 'src_a', relativePath: name },
      status: 'ok',
      facts: { directMediaCount: index === 0 ? 3 : 9, childDirectoryCount: 0 },
      mtimeMs: 100 + index,
      approximate: { coverSamples: [] }
    })),
    directMedia: images.map((name, index) => ({
      name,
      relativePath: name,
      size: 1024 * (index + 1),
      mtimeMs: 200 + index
    })),
    approximate: { coverSamples: [] }
  };
}

function installMock({ data = snapshot(), files = [], favorites = { folders: [], albums: [], images: [] } } = {}) {
  const calls = [];
  window.electronAPI = {
    platform: 'darwin',
    invoke: jest.fn(async (channel, payload) => {
      calls.push([channel, payload]);
      if (channel === 'get-directory-level-v1') return { ok: true, data };
      if (channel === 'list-directory-files-v1') return { success: true, files };
      if (channel === 'load-favorites') return JSON.parse(JSON.stringify(favorites));
      if (channel === 'save-favorites') {
        favorites = payload;
        return { success: true, data: favorites };
      }
      if (channel === 'copy-images-to-clipboard') return { success: true, count: payload.length };
      if (channel === 'trash-image') return { success: true };
      if (channel === 'show-in-folder') return { success: true };
      if (channel === 'open-path-external') return { success: true };
      return { ok: true, data: {} };
    })
  };
  if (!window.ResizeObserver) {
    window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  }
  return { calls };
}

function folderPage(extra = {}) {
  return (
    <FolderPage
      source={SOURCE}
      relativePath=""
      viewMode="grid"
      onOpenFolder={jest.fn()}
      onOpenRoots={jest.fn()}
      onOpenInNewTab={jest.fn()}
      onOpenInNewWindow={jest.fn()}
      {...extra}
    />
  );
}

function renderPage(extra = {}) {
  return render(folderPage(extra));
}

describe('文件夹页 · 完整显示', () => {
  beforeEach(() => window.localStorage.clear());

  test('按钮提示切换效果，只让图片卡片完整显示', async () => {
    installMock({ data: snapshot({ folders: ['套图一'], images: ['1.jpg'] }) });
    renderPage();

    const imageCover = (await screen.findByText('1.jpg')).closest('.grid-card').querySelector('.grid-card-cover');
    const folderCover = screen.getByText('套图一').closest('.grid-card').querySelector('.grid-card-cover');
    const fit = screen.getByRole('button', { name: '完整显示' });
    expect(imageCover).not.toHaveClass('contain');
    expect(fit).toHaveAttribute('title', '完整显示');

    await userEvent.click(fit);
    expect(fit).toHaveAttribute('aria-pressed', 'true');
    expect(fit).toHaveAttribute('title', '完整显示（点击切换为铺满裁切）');
    expect(imageCover).toHaveClass('contain');
    expect(folderCover).not.toHaveClass('contain');
  });

  test('不卸载页面时，切换目录或来源会恢复各自的完整显示偏好', async () => {
    installMock({ data: snapshot({ images: ['1.jpg'] }) });
    const otherSource = { sourceId: 'src_b', label: 'B-库', rootPath: '/B' };
    window.localStorage.setItem('pav.fit.v1:src_b:', '1');
    const { rerender } = renderPage();
    const fitButton = () => screen.findByRole('button', { name: '完整显示' });
    await userEvent.click(await fitButton());

    rerender(folderPage({ relativePath: '另一个目录' }));
    expect(await fitButton()).toHaveAttribute('aria-pressed', 'false');

    rerender(folderPage({ source: otherSource }));
    expect(await fitButton()).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(await fitButton());

    rerender(folderPage());
    expect(await fitButton()).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('文件夹页 · 收藏入口', () => {
  beforeEach(() => window.localStorage.clear());

  test('图片卡片有心形，点它只切收藏、不打开查看器', async () => {
    const { calls } = installMock({ data: snapshot({ images: ['1.jpg'] }) });
    const { container } = renderPage();

    const heart = await screen.findByRole('button', { name: '收藏' });
    await userEvent.click(heart);

    await waitFor(() => {
      const save = calls.find(([channel]) => channel === 'save-favorites');
      expect(save).toBeTruthy();
      expect(save[1].images.map((item) => item.path)).toContain('/A/1.jpg');
    });
    // 收藏不应打开查看器
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  test('普通文件夹页头也有收藏心形（不再只在纯图片相簿出现）', async () => {
    installMock({ data: snapshot({ folders: ['套图一'] }) });
    renderPage();

    expect(await screen.findByRole('button', { name: '收藏这个文件夹' })).toBeInTheDocument();
  });

  test('网格卡片右键出现菜单：打开 / 新标签 / 新窗口 / 收藏 / Finder', async () => {
    installMock({ data: snapshot({ folders: ['套图一'] }) });
    const { container } = renderPage();

    await screen.findByText('套图一');
    const card = container.querySelector('.grid-card');
    fireEvent.contextMenu(card);

    const menu = await screen.findByRole('menu', { name: '卡片菜单' });
    expect(within(menu).getByRole('menuitem', { name: '打开' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: '在新标签页打开' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: '在新窗口中打开' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: '添加到收藏' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: '在 Finder 中显示' })).toBeInTheDocument();
  });
});

describe('文件夹页 · 排序', () => {
  beforeEach(() => window.localStorage.clear());

  const listNames = container => Array.from(
    container.querySelectorAll('.folder-row .c-name span'), el => el.textContent
  );

  test.each([
    ['name', 'asc', ['B', 'D', 'A', 'C']],
    ['name', 'desc', ['D', 'B', 'C', 'A']],
    ['imageCount', 'asc', ['D', 'B', 'C', 'A']],
    ['imageCount', 'desc', ['B', 'D', 'A', 'C']],
    ['childCount', 'asc', ['B', 'D', 'A', 'C']],
    ['childCount', 'desc', ['D', 'B', 'C', 'A']],
    ['mtimeMs', 'asc', ['B', 'D', 'A', 'C']],
    ['mtimeMs', 'desc', ['D', 'B', 'C', 'A']]
  ])('分组按 %s %s 排序时，两个文件夹分组各自排序、图片最后', async (field, direction, expected) => {
    const data = snapshot({ folders: ['A', 'B', 'C', 'D'], images: ['0.jpg'] });
    data.children.forEach((child, index) => {
      child.facts = { directMediaCount: 40 - index * 10, childDirectoryCount: index + 1 };
    });
    installMock({ data, favorites: { folders: [{ path: '/A/B' }], albums: [{ path: '/A/D' }] } });
    setFolderSort(SOURCE.sourceId, '', { field, direction });
    const { container } = renderPage({ viewMode: 'list' });
    await waitFor(() => expect(listNames(container)).toEqual([...expected, '0.jpg']));
  });

  test.each([
    ['name', 'asc', 'Z.jpg', ['B', 'D', '0.jpg', 'A', 'Z.jpg'], ['0.jpg', 'A', 'B', 'D', 'Z.jpg']],
    ['mtimeMs', 'desc', '0.jpg', ['D', 'B', 'Z.jpg', '0.jpg', 'A'], ['Z.jpg', '0.jpg', 'D', 'B', 'A']]
  ])('混排按 %s %s 时只置顶红心文件夹，关闭后恢复混排', async (field, direction, likedImage, pinned, normal) => {
    installMock({
      data: snapshot({ folders: ['A', 'B', 'D'], images: ['0.jpg', 'Z.jpg'] }),
      favorites: { folders: [{ path: '/A/B' }, { path: '/A/D' }], images: [{ path: `/A/${likedImage}` }] }
    });
    saveSettings({ homeSortGrouping: 'mixed' });
    setFolderSort(SOURCE.sourceId, '', { field, direction });
    const { container } = renderPage({ viewMode: 'list' });
    await waitFor(() => expect(listNames(container)).toEqual(pinned));
    expect(within(screen.getByText(likedImage).closest('.folder-row'))
      .getByRole('button', { name: '取消收藏' })).toBeInTheDocument();

    await act(async () => saveSettings({ pinFavoriteFolders: false }));
    expect(listNames(container)).toEqual(normal);
  });

  test('网格点击文件夹红心后立即重排，取消后恢复', async () => {
    installMock({ data: snapshot({ folders: ['A', 'B'] }) });
    const { container } = renderPage();
    const names = () => Array.from(container.querySelectorAll('.grid-card-name'), el => el.textContent);
    const folder = within((await screen.findByText('B')).closest('article'));
    expect(names()).toEqual(['A', 'B']);
    await userEvent.click(folder.getByRole('button', { name: '收藏' }));
    await waitFor(() => expect(names()).toEqual(['B', 'A']));
    await userEvent.click(folder.getByRole('button', { name: '取消收藏' }));
    await waitFor(() => expect(names()).toEqual(['A', 'B']));
  });

  test('点列头切换排序与升降序', async () => {
    installMock({ data: snapshot({ folders: ['少的三张', '多的九张'] }) });
    const { container } = renderPage({ viewMode: 'list' });

    const header = await screen.findByRole('columnheader', { name: /图片 \/ 类型/ });
    await userEvent.click(header);

    const names = () => [...container.querySelectorAll('.folder-row .c-name span')].map((el) => el.textContent);
    // 图片数第一次点击按降序：九张在前
    await waitFor(() => expect(names()[0]).toBe('多的九张'));
    expect(screen.getByRole('columnheader', { name: /图片 \/ 类型/ })).toHaveAttribute('aria-sort', 'descending');

    await userEvent.click(screen.getByRole('columnheader', { name: /图片 \/ 类型/ }));
    await waitFor(() => expect(names()[0]).toBe('少的三张'));
    expect(screen.getByRole('columnheader', { name: /图片 \/ 类型/ })).toHaveAttribute('aria-sort', 'ascending');
  });
});

describe('文件夹页 · 其他文件', () => {
  beforeEach(() => window.localStorage.clear());
  const files = [
    { name: 'A.pdf', kind: 'document', size: 200, mtimeMs: 100 },
    { name: 'B.pdf', kind: 'document', size: 100, mtimeMs: 200 }
  ];

  test('网格搜到的只有其他文件时提示切列表，列表计数包含它们', async () => {
    installMock({ data: snapshot({ images: ['1.jpg'] }), files });
    function SearchPage() {
      const [viewMode, setViewMode] = React.useState('grid');
      return <FolderPage source={SOURCE} relativePath="" viewMode={viewMode}
        onViewModeChange={setViewMode} searchQuery=".pdf" />;
    }
    render(<SearchPage />);
    await userEvent.click(await screen.findByRole('button', { name: '用列表查看' }));
    expect(await screen.findByText('A.pdf')).toBeVisible();
    expect(screen.getByText('B.pdf')).toBeVisible();
    expect(screen.getAllByText(/^2 个结果/).length).toBeGreaterThan(0);
  });

  test('非图片文件按照对应列的字段和方向排序', async () => {
    installMock({ data: snapshot({ folders: ['目录'] }), files });
    const { container } = renderPage({ viewMode: 'list' });
    await screen.findByText('A.pdf');
    const order = () => [...container.querySelectorAll('.folder-row.file .c-name span')].map(el => el.textContent);
    await userEvent.click(screen.getByRole('columnheader', { name: /修改日期/ }));
    expect(order()).toEqual(['B.pdf', 'A.pdf']);
    await userEvent.click(screen.getByRole('columnheader', { name: /修改日期/ }));
    expect(order()).toEqual(['A.pdf', 'B.pdf']);
    await userEvent.click(screen.getByRole('columnheader', { name: /子文件夹 \/ 大小/ }));
    await userEvent.click(screen.getByRole('columnheader', { name: /子文件夹 \/ 大小/ }));
    expect(order()).toEqual(['B.pdf', 'A.pdf']);
  });
});

describe('长目录的键盘导航', () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => jest.restoreAllMocks());

  test.each(['grid', 'list'])('%s：End / Home 滚到首尾，并挂载可见的选中项', async (viewMode) => {
    jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(640);
    jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(320);
    jest.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function () {
      return parseFloat(this.querySelector('.folder-scroll-inner')?.style.height) || 320;
    });
    const images = Array.from({ length: 200 }, (_, index) => `photo-${index}.jpg`);
    const files = viewMode === 'list' ? [{ name: 'last.pdf', kind: 'document' }] : [];
    const { calls } = installMock({ data: snapshot({ images }), files });
    renderPage({ viewMode });
    const lastName = viewMode === 'grid' ? images.at(-1) : 'last.pdf';
    await screen.findByText(images[0]);
    expect(screen.queryByText(lastName)).not.toBeInTheDocument();
    const scroll = screen.getByLabelText(viewMode === 'grid' ? '文件网格' : '文件列表');
    const columns = viewMode === 'grid' ? scroll.querySelector('.vg-row').childElementCount : 1;
    expect(columns).toBeGreaterThan(viewMode === 'grid' ? 1 : 0);
    scroll.focus();
    fireEvent.keyDown(scroll, { key: 'End' });
    expect((await screen.findByText(lastName)).closest('[data-key]')).toHaveClass('selected');
    expect(scroll.scrollTop).toBeGreaterThan(0);

    // 手动滚离当前选中项，再用方向键移动到另一个尚未挂载的尾部项。
    scroll.scrollTop = 0;
    fireEvent.scroll(scroll);
    await waitFor(() => expect(screen.queryByText(lastName)).not.toBeInTheDocument());
    if (viewMode === 'list') {
      fireEvent.keyDown(scroll, { key: 'Enter' });
      expect(calls).toContainEqual(['open-path-external', '/A/last.pdf']);
    }
    const previousName = images.at(viewMode === 'grid' ? -(columns + 1) : -1);
    fireEvent.keyDown(scroll, { key: 'ArrowUp' });
    expect((await screen.findByText(previousName)).closest('[data-key]')).toHaveClass('selected');
    expect(scroll.scrollTop).toBeGreaterThan(0);

    fireEvent.keyDown(scroll, { key: 'Home' });
    expect((await screen.findByText(images[0])).closest('[data-key]')).toHaveClass('selected');
    expect(scroll.scrollTop).toBeLessThanOrEqual(34);
  });
});

describe('文件夹页 · 搜索', () => {
  beforeEach(() => window.localStorage.clear());

  test('多词查当前层视频和压缩包，改词不重扫目录', async () => {
    const { calls } = installMock({
      data: snapshot({ images: ['流萤-01.jpg'] }),
      files: [
        { name: '流萤-０１.MP4', kind: 'video', size: 200, mtimeMs: 100 },
        { name: '流萤-01.zip', kind: 'archive', size: 100, mtimeMs: 200 },
        { name: '流萤-02.zip', kind: 'archive', size: 100, mtimeMs: 200 }
      ]
    });
    const { rerender } = renderPage({ viewMode: 'list', searchQuery: 'ｍｐ４　０１' });
    expect(await screen.findByText('流萤-０１.MP4')).toBeVisible();
    expect(screen.queryByText('流萤-01.jpg')).not.toBeInTheDocument();
    const viewport = screen.getByLabelText('文件列表');
    rerender(folderPage({ viewMode: 'list', searchQuery: 'zip ０１' }));
    expect(await screen.findByText('流萤-01.zip')).toBeVisible();
    expect(screen.queryByText('流萤-02.zip')).not.toBeInTheDocument();
    expect(screen.getByLabelText('文件列表')).toBe(viewport);
    expect(calls.filter(([channel]) => channel === 'get-directory-level-v1')).toHaveLength(1);
    expect(calls.filter(([channel]) => channel === 'list-directory-files-v1')).toHaveLength(1);
  });

  test('搜索词从外面传入，页面只负责过滤与计数', async () => {
    installMock({ data: snapshot({ folders: ['流萤 01', '流萤 02', '别的套图'] }) });
    const { rerender } = renderPage({ searchQuery: '' });

    expect(await screen.findByText('别的套图')).toBeInTheDocument();

    rerender(
      <FolderPage
        source={SOURCE}
        relativePath=""
        viewMode="grid"
        onOpenFolder={jest.fn()}
        onOpenRoots={jest.fn()}
        searchQuery="０１　流萤"
        onSearchChange={jest.fn()}
      />
    );

    await waitFor(() => expect(screen.queryByText('别的套图')).not.toBeInTheDocument());
    expect(screen.getByText('流萤 01')).toBeInTheDocument();
    expect(screen.queryByText('流萤 02')).not.toBeInTheDocument();
    expect(screen.getAllByText(/^1 个结果$/).length).toBeGreaterThan(0);
  });

describe('容器文件夹封面（按需向下取图）', () => {
  test('自己没图时会请求并显示拼贴封面', async () => {
    const calls = [];
    window.electronAPI = {
      platform: 'darwin',
      invoke: jest.fn(async (channel, payload) => {
        calls.push([channel, payload]);
        if (channel === 'get-folder-cover-v1') {
          return {
            success: true,
            samples: ['容器/子/1.jpg', '容器/子/2.jpg', '容器/子/3.jpg', '容器/子/4.jpg']
          };
        }
        return { ok: true, data: {} };
      })
    };

    const item = {
      kind: 'folder',
      key: 'folder:容器',
      name: '容器',
      relativePath: '容器',
      childCount: 2,
      imageCount: 0,
      coverSamples: []
    };
    const { container } = render(
      <GridCard item={item} rootPath="/A" width={180} coverHeight={240} />
    );

    await waitFor(() => expect(container.querySelector('.collage')).toBeTruthy());
    expect(calls.some(([channel]) => channel === 'get-folder-cover-v1')).toBe(true);
  });

  test('卡片复用时用新的目录时间刷新兜底封面', async () => {
    const rootPath = '/cover-refresh';
    const item = { kind: 'folder', key: 'folder:容器', name: '容器', relativePath: '容器', childCount: 1 };
    window.electronAPI = {
      invoke: jest.fn(async (channel, payload) => {
        if (channel === 'get-folder-cover-v1') {
          return { success: true, samples: [payload.mtimeMs === 200 ? '容器/新.jpg' : '容器/旧.jpg'] };
        }
        if (channel === 'get-thumbnail') return payload;
        return {};
      })
    };
    const card = (mtimeMs) => <GridCard item={{ ...item, mtimeMs }} rootPath={rootPath} width={180} coverHeight={240} />;
    const { container, rerender } = render(card(100));
    await waitFor(() => expect(container.querySelector('img')).toHaveAttribute('src', `${rootPath}/容器/旧.jpg`));
    rerender(card(200));
    await waitFor(() => expect(container.querySelector('img')).toHaveAttribute('src', `${rootPath}/容器/新.jpg`));
  });

  test('快照里已有足够封面时不再发请求', async () => {
    const calls = [];
    window.electronAPI = {
      platform: 'darwin',
      invoke: jest.fn(async (channel) => {
        calls.push(channel);
        return { ok: true, data: {} };
      })
    };

    const item = {
      kind: 'folder',
      key: 'folder:套图',
      name: '套图',
      relativePath: '套图',
      childCount: 2,
      imageCount: 3,
      coverSamples: ['套图/1.jpg', '套图/2.jpg', '套图/3.jpg']
    };
    const { container } = render(
      <GridCard item={item} rootPath="/A" width={180} coverHeight={240} />
    );

    await waitFor(() => expect(container.querySelector('.collage')).toBeTruthy());
    expect(calls).not.toContain('get-folder-cover-v1');
  });
});
});

describe('文件夹网格 · 多选文件操作', () => {
  beforeEach(() => window.localStorage.clear());

  test.each(['⌘⌫', 'context menu'])('方向键选中的照片可以复制并通过 %s 移到废纸篓', async (action) => {
    const { calls } = installMock({ data: snapshot({ images: ['1.jpg', '2.jpg'] }) });
    const confirm = mockConfirmDialog().mockResolvedValue(true);
    renderPage();
    const card = (await screen.findByText('1.jpg')).closest('article');
    const grid = screen.getByLabelText('文件网格');
    grid.focus();
    fireEvent.keyDown(grid, { key: 'ArrowDown' });
    expect(card).toHaveClass('selected');
    fireEvent.copy(grid);
    expect(calls).toContainEqual(['copy-images-to-clipboard', ['/A/1.jpg']]);

    if (action === 'context menu') {
      fireEvent.contextMenu(card);
      await userEvent.click(screen.getByRole('menuitem', { name: '移到废纸篓' }));
    } else {
      fireEvent.keyDown(grid, { key: 'Backspace' });
      fireEvent.keyDown(grid, { key: 'Delete', repeat: true });
      fireEvent.keyDown(grid, { key: 'Backspace', metaKey: true, repeat: true });
      expect(confirm).not.toHaveBeenCalled();
      fireEvent.keyDown(grid, { key: 'Backspace', metaKey: true });
    }
    await waitFor(() => expect(screen.queryByText('1.jpg')).not.toBeInTheDocument());
    expect(calls.filter(([channel]) => channel === 'trash-image')).toEqual([
      ['trash-image', { path: '/A/1.jpg', size: 1024, mtimeMs: 200 }]
    ]);
  });

  test('⌘⌫ 只把所选图片移到废纸篓，部分失败后仍可重试', async () => {
    const { calls } = installMock({ data: snapshot({ images: ['1.jpg', '2.jpg', '3.jpg'] }) });
    const original = window.electronAPI.invoke;
    window.electronAPI.invoke = (channel, payload) => {
      if (channel === 'trash-image') {
        calls.push([channel, payload]);
        return Promise.resolve((payload.path || payload) === '/A/2.jpg'
          ? { success: false, skipped: true, conflict: 'file-changed' }
          : { success: true });
      }
      return original(channel, payload);
    };
    const confirm = mockConfirmDialog().mockResolvedValue(true);
    renderPage();
    fireEvent.click((await screen.findByText('1.jpg')).closest('article'), { metaKey: true });
    fireEvent.click(screen.getByText('2.jpg').closest('article'), { metaKey: true });
    const grid = screen.getByLabelText('文件网格');
    grid.focus();
    fireEvent.keyDown(grid, { key: 'Backspace', metaKey: true });
    await waitFor(() => expect(screen.queryByText('1.jpg')).not.toBeInTheDocument());
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0].message).toContain('2 张');
    expect(calls.filter(([channel]) => channel === 'trash-image')).toEqual([
      ['trash-image', { path: '/A/1.jpg', size: 1024, mtimeMs: 200 }],
      ['trash-image', { path: '/A/2.jpg', size: 2048, mtimeMs: 201 }]
    ]);
    expect(screen.getByText('2.jpg').closest('article')).toHaveClass('selected');
    expect(screen.getByText('3.jpg').closest('article')).not.toHaveClass('selected');
    expect(screen.getByRole('status')).toHaveTextContent('1 张图片已变化，已跳过（请刷新后重试）');
  });

  test('从已选缩略图拖出整批，未选缩略图只拖出自己', async () => {
    const { calls } = installMock({ data: snapshot({ images: ['1.jpg', '2.jpg', '3.jpg'] }) });
    window.electronAPI.send = (channel, payload) => calls.push([channel, payload]);
    renderPage();
    const card = (name) => screen.getByText(name).closest('article');
    await screen.findByText('1.jpg');
    fireEvent.click(card('1.jpg'), { metaKey: true });
    fireEvent.click(card('2.jpg'), { metaKey: true });
    const selectedCover = card('2.jpg').querySelector('.grid-card-cover');
    const unselectedCover = card('3.jpg').querySelector('.grid-card-cover');
    expect(selectedCover).toHaveAttribute('draggable', 'true');
    expect(unselectedCover).toHaveAttribute('draggable', 'true');
    fireEvent(selectedCover, new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    fireEvent.dragStart(selectedCover);
    fireEvent(unselectedCover, new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    fireEvent.dragStart(unselectedCover);
    expect(calls.filter(([channel]) => channel === 'drag-images')).toEqual([
      ['drag-images', ['/A/1.jpg', '/A/2.jpg']],
      ['drag-images', ['/A/3.jpg']]
    ]);
  });
});

test('文件夹收藏写入失败在底栏提示，不打开查看器', async () => {
  installMock({ data: snapshot({ images: ['1.jpg'] }) });
  const invoke = window.electronAPI.invoke.getMockImplementation();
  window.electronAPI.invoke.mockImplementation((channel, payload) => (
    channel === 'save-favorites' ? Promise.reject(new Error('EACCES')) : invoke(channel, payload)
  ));
  renderPage();
  await userEvent.click(await screen.findByRole('button', { name: '收藏' }));
  expect(await screen.findByText('未能保存收藏，请重试。')).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('收藏文件夹卡片和当前页使用绝对封面路径', async () => {
  const data = snapshot({ folders: ['相簿'], images: ['root.jpg'] });
  data.children[0].approximate.coverSamples = ['相簿/1.jpg'];
  const { calls } = installMock({ data });
  renderPage();
  const card = (await screen.findByText('相簿')).closest('article');
  fireEvent.click(within(card).getByRole('button', { name: '收藏' }));
  await waitFor(() => expect(calls).toContainEqual(['save-favorites', expect.objectContaining({
    albums: [expect.objectContaining({ previewImagePath: '/A/相簿/1.jpg',
      previewImages: [{ path: '/A/相簿/1.jpg', name: '1.jpg' }] })]
  })]));
  fireEvent.click(screen.getByRole('button', { name: '收藏这个文件夹' }));
  await waitFor(() => expect(calls).toContainEqual(['save-favorites', expect.objectContaining({
    folders: [expect.objectContaining({ previewImagePath: '/A/root.jpg' })]
  })]));
});
