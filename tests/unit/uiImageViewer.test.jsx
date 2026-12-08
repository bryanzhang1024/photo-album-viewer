import { mockOrientationProbes, testImageUrl } from '../helpers/viewerOrientationMock';
import { mockConfirmDialog } from '../helpers/confirmDialogMock';
import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import ImageViewer from '../../src/ui/components/ImageViewer';
import { localImageUrl } from '../../src/ui/data/album';

const IMAGES = [
  { path: '/A/a/1.jpg', name: '1.jpg', size: 1024, mtimeMs: 0 },
  { path: '/A/a/2.jpg', name: '2.jpg', size: 2048, mtimeMs: 0 },
  { path: '/A/a/3.jpg', name: '3.jpg', size: 4096, mtimeMs: 0 }
];

function renderViewer(onClose = jest.fn(), images = IMAGES, props = {}) {
  window.electronAPI = {
    platform: 'darwin',
    ...(activeOrientationProbe && {
      getLocalImageUrl: testImageUrl
    }),
    invoke: jest.fn(async (channel) => {
      if (channel === 'load-favorites') return { ok: true, data: { folders: [], albums: [], images: [] } };
      return { ok: true, data: {} };
    })
  };
  const view = render(
    <ImageViewer
      images={images}
      initialIndex={0}
      title="套图"
      albumPath="/A/a"
      albumName="套图"
      onClose={onClose}
      {...props}
    />
  );
  return { ...view, onClose };
}

test('the local-image URL changes when a replacement at the same path has a different size', () => {
  window.electronAPI = {
    getLocalImageUrl: (path, version) => `local-image-protocol://${encodeURIComponent(path)}?v=${version}`
  };
  const first = localImageUrl(IMAGES[0].path, IMAGES[0]);
  const replaced = localImageUrl(IMAGES[0].path, { ...IMAGES[0], size: 10 });
  expect(first).toContain('0:1024');
  expect(replaced).not.toBe(first);
});

describe('查看器 · 慢图过渡期', () => {
  async function renderSlowViewer(props = {}) {
    const invoke = jest.fn(async (channel) => {
      if (channel === 'load-favorites') return { version: 1, folders: [], albums: [], images: [] };
      if (channel === 'get-image-metadata') return { success: false };
      return { success: true };
    });
    window.electronAPI = {
      platform: 'darwin',
      invoke,
      getLocalImageUrl: (path, _version, retry) => `local-image-protocol://${encodeURIComponent(path)}${retry ? '?retry=1' : ''}`
    };
    const onClose = jest.fn();
    const view = render(<ImageViewer images={IMAGES} onClose={onClose} {...props} />);
    const image = () => view.container.querySelector('.viewer-image');
    const load = () => fireEvent.load(image());
    const next = () => fireEvent.keyDown(window, { key: 'ArrowRight' });
    await act(async () => load());
    return { ...view, invoke, load, next, onClose };
  }

  test('保留上一帧，拦截对象命令，直至目标图片可见', async () => {
    const { container, invoke, load, next } = await renderSlowViewer();
    const confirm = mockConfirmDialog().mockResolvedValue(false);
    next();
    expect(container.querySelector('.viewer-previous img')).toHaveAttribute('src', window.electronAPI.getLocalImageUrl(IMAGES[0].path));
    expect(screen.getByRole('status')).toHaveTextContent('正在加载');
    fireEvent.keyDown(window, { key: 't' });
    fireEvent.keyDown(window, { key: 'i' });

    const buttons = ['收藏', '复制文件', '复制路径', '复制完整路径', '在 Finder 中显示', '移到废纸篓'];
    for (const name of buttons) {
      const button = screen.getByRole('button', { name });
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    await act(async () => {
      fireEvent.keyDown(window, { key: 'c', metaKey: true });
      window.dispatchEvent(new Event('pav:copy-image'));
      window.dispatchEvent(new Event('pav:copy-image-path'));
      fireEvent.keyDown(window, { key: 'l' });
      fireEvent.keyDown(window, { key: 'c' });
      fireEvent.keyDown(window, { key: 'o' });
      fireEvent.keyDown(window, { key: 'Delete' });
      fireEvent.keyDown(window, { key: 'Backspace', metaKey: true });
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(invoke.mock.calls.filter(([channel]) => /^(copy-|save-favorites|show-in-folder|trash-image)/.test(channel))).toEqual([]);

    load();
    expect(screen.queryByText('正在加载…')).not.toBeInTheDocument();
    for (const name of buttons) expect(screen.getByRole('button', { name })).toBeEnabled();
    await userEvent.keyboard('l');
    expect(invoke).toHaveBeenCalledWith('save-favorites', expect.objectContaining({
      images: [expect.objectContaining({ path: IMAGES[1].path })]
    }), 1);
  });

  test.each([
    ['Esc', () => fireEvent.keyDown(window, { key: 'Escape' })],
    ['右键', () => fireEvent.contextMenu(screen.getByRole('dialog', { name: '大图查看器' }))],
    ['⌘W', () => fireEvent.keyDown(window, { key: 'w', metaKey: true })],
    ['系统菜单', () => act(() => window.dispatchEvent(new Event('pav:close-viewer')))],
    ['关闭按钮', () => fireEvent.click(screen.getByRole('button', { name: '关闭' }))]
  ])('%s 在慢图过渡期间仍回到上一张实际呈现的图片', async (_name, close) => {
    const { next, onClose } = await renderSlowViewer();
    next();
    close();
    expect(onClose).toHaveBeenCalledWith(0);
  });

  test('关闭时返回新列表中实际呈现图片的位置，而不是旧下标', async () => {
    const { next, onClose, rerender } = await renderSlowViewer();
    next();
    rerender(<ImageViewer images={[IMAGES[2], IMAGES[0], IMAGES[1]]} onClose={onClose} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledWith(1);
  });

  test('坏图占位不是实际呈现的图片', async () => {
    const { next, onClose, container } = await renderSlowViewer();
    next();
    fireEvent.error(container.querySelector('.viewer-image'));
    expect(screen.getByText('这张图片无法解码。')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledWith(0);
  });

  test('a failed converted preview retries once before displaying the broken-image status', async () => {
    const second = { ...IMAGES[1], path: '/A/a/2.tiff' };
    const { next, container } = await renderSlowViewer({ images: [IMAGES[0], second] });
    next();
    fireEvent.error(container.querySelector('.viewer-image'));
    expect(container.querySelector('.viewer-image').getAttribute('src')).toContain('retry=1');
    expect(screen.queryByText('这张图片无法解码。')).not.toBeInTheDocument();
    fireEvent.error(container.querySelector('.viewer-image'));
    expect(screen.getByText('这张图片无法解码。')).toBeInTheDocument();
  });

  test('确认框显示并冻结要移入废纸篓的文件，即使确认期间翻页', async () => {
    const onDeleted = jest.fn();
    const { invoke, load, next } = await renderSlowViewer({ onDeleted });
    let accept;
    const confirm = mockConfirmDialog().mockImplementation(() => new Promise(resolve => { accept = resolve; }));
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: '将「1.jpg」移到废纸篓？' }));
    next();
    load();
    await act(async () => accept(true));
    expect(invoke.mock.calls.filter(([channel]) => channel === 'trash-image')).toEqual([
      ['trash-image', { path: IMAGES[0].path, size: 1024, mtimeMs: 0 }]
    ]);
    expect(onDeleted).toHaveBeenCalledWith(IMAGES[0]);
    expect(screen.getByText(/2 \/ 3/)).toBeInTheDocument();
  });

  test('同名图片已变化时保留当前照片并提示没有删除', async () => {
    const onDeleted = jest.fn();
    const { invoke } = await renderSlowViewer({ onDeleted });
    const original = invoke.getMockImplementation();
    invoke.mockImplementation(async (channel, ...args) => channel === 'trash-image'
      ? { success: false, skipped: true, conflict: 'file-changed', error: '图片已变化，未移到废纸篓；请刷新后重试' }
      : original(channel, ...args));
    mockConfirmDialog().mockResolvedValue(true);

    fireEvent.keyDown(window, { key: 'Delete' });

    expect(await screen.findByText(/图片已变化.*未移到废纸篓/)).toBeInTheDocument();
    expect(screen.getByAltText('1.jpg')).toBeInTheDocument();
    expect(onDeleted).not.toHaveBeenCalled();
  });
});

describe('查看器 · Esc 分层与输入', () => {
  test('Esc 三级：先关信息面板，再关查看器', async () => {
    const { onClose } = renderViewer();

    await userEvent.click(screen.getByRole('button', { name: '图片信息' }));
    expect(screen.getByRole('button', { name: '图片信息' })).toHaveAttribute('aria-pressed', 'true');

    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: '图片信息' })).toHaveAttribute('aria-pressed', 'false');
    expect(onClose).not.toHaveBeenCalled();

    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('普通滚轮翻页，⌘+滚轮缩放不翻页', async () => {
    const stage = () => screen.getByRole('dialog', { name: '大图查看器' }).querySelector('.viewer-stage');

    const { unmount } = render(
      <ImageViewer images={IMAGES} initialIndex={0} title="套图" albumPath="/A/a" albumName="套图" onClose={jest.fn()} />
    );
    expect(screen.getAllByText(/1 \/ 3/).length).toBeGreaterThan(0);

    fireEvent.wheel(stage(), { deltaY: 120 });
    await waitFor(() => expect(screen.getAllByText(/2 \/ 3/).length).toBeGreaterThan(0));
    unmount();
  });

  test('右键关闭查看器', async () => {
    const { onClose } = renderViewer();
    fireEvent.contextMenu(screen.getByRole('dialog', { name: '大图查看器' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('⌘C 复制文件、菜单快捷键和按钮复制路径，旧像素快捷键不再写入', async () => {
    const calls = [];
    window.electronAPI = {
      platform: 'darwin',
      invoke: jest.fn(async (...args) => {
        calls.push(args);
        if (args[0] === 'load-favorites') return { folders: [], albums: [], images: [] };
        return { success: true };
      })
    };
    render(
      <ImageViewer images={IMAGES} initialIndex={0} title="套图" albumPath="/A/a" albumName="套图" onClose={jest.fn()} />
    );

    await userEvent.keyboard('{Meta>}c{/Meta}');
    expect(calls.some(([channel, , mode]) => channel === 'copy-image-to-clipboard' && mode === 'file')).toBe(true);

    expect(await screen.findByText('已复制原图')).toHaveClass('viewer-toast');
    await userEvent.keyboard('{Meta>}{Shift>}c{/Shift}{/Meta}');
    expect(screen.queryByRole('button', { name: '复制像素' })).not.toBeInTheDocument();
    expect(calls.filter(([channel]) => channel === 'copy-image-to-clipboard')).toHaveLength(1);

    fireEvent.keyDown(window, { key: 'ç', code: 'KeyC', metaKey: true, altKey: true });
    fireEvent.keyDown(window, { key: 'c', code: 'KeyC', metaKey: true, altKey: true });
    await act(async () => window.dispatchEvent(new CustomEvent('pav:copy-image-path')));
    expect(calls.filter(([channel]) => channel === 'copy-image-to-clipboard')).toHaveLength(1);
    expect(calls.filter(([channel]) => channel === 'copy-paths-to-clipboard')).toEqual([
      ['copy-paths-to-clipboard', ['/A/a/1.jpg']]
    ]);
    expect(await screen.findByText('已复制路径')).toHaveClass('viewer-toast');

    await userEvent.keyboard('t');
    fireEvent.click(screen.getByRole('button', { name: '复制路径' }));
    await waitFor(() => expect(calls.filter(([channel]) => channel === 'copy-paths-to-clipboard')).toHaveLength(2));
    await userEvent.keyboard('i');
    expect(screen.getByText('/A/a/1.jpg')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '在 Finder 中显示' }));
    expect(calls.some(([channel]) => channel === 'show-in-folder')).toBe(true);
  });

  test('V 切换双页，标题显示跨页序号', async () => {
    const probe = prepareOrientationProbes();
    renderViewer();
    await userEvent.keyboard('v');
    await probe.complete('1.jpg', '2.jpg');

    const title = screen.getByText(/1–2 \/ 3/);
    expect(title).toBeInTheDocument();
  });

  test.each([
    [4, '3–4 / 4'],
    [5, '5 / 5']
  ])('双页查看 %i 张图片时，向前回绕落在最后一个跨页边界', async (count, lastSpread) => {
    const images = Array.from({ length: count }, (_, index) => ({
      path: `/A/a/${index + 1}.jpg`, name: `${index + 1}.jpg`
    }));
    const probe = prepareOrientationProbes();
    renderViewer(jest.fn(), images);
    await userEvent.keyboard('v');
    await probe.complete(...images.map(image => image.name));
    await userEvent.keyboard('{ArrowLeft}');
    expect(screen.getByText(`· ${lastSpread}`)).toBeInTheDocument();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByText(`· 1–2 / ${count}`)).toBeInTheDocument();
  });

  test('滚轮防抖：连续小位移不翻页，累计过阈值只翻一张', async () => {
    renderViewer();
    const stage = () => screen.getByRole('dialog', { name: '大图查看器' }).querySelector('.viewer-stage');

    fireEvent.wheel(stage(), { deltaY: 40 });
    fireEvent.wheel(stage(), { deltaY: 40 });
    expect(screen.getAllByText(/1 \/ 3/).length).toBeGreaterThan(0);

    fireEvent.wheel(stage(), { deltaY: 60 });
    await waitFor(() => expect(screen.getAllByText(/2 \/ 3/).length).toBeGreaterThan(0));
  });

  test('到最后一张再往后会回到第一张，并提示已回到首张', async () => {
    window.electronAPI = {
      platform: 'darwin',
      invoke: jest.fn(async (channel) => {
        if (channel === 'load-favorites') return { folders: [], albums: [], images: [] };
        return { success: true };
      })
    };
    render(
      <ImageViewer
        images={IMAGES}
        initialIndex={2}
        title="套图"
        albumPath="/A/a"
        albumName="套图"
        onClose={jest.fn()}
      />
    );

    await userEvent.keyboard('{ArrowRight}');
    await waitFor(() => expect(screen.getAllByText(/1 \/ 3/).length).toBeGreaterThan(0));
    expect(screen.getByRole('status')).toHaveTextContent('已到末尾，已回到第一张');
  });

  test('底部工具栏默认隐藏，鼠标到底部附近才出现', async () => {
    renderViewer();
    const viewer = screen.getByRole('dialog', { name: '大图查看器' });
    expect(viewer.querySelector('.viewer-bar').className).toContain('hidden');

    // 鼠标还在画面上半部分：保持隐藏
    fireEvent.mouseMove(viewer, { clientY: 100 });
    expect(viewer.querySelector('.viewer-bar').className).toContain('hidden');

    // 移到窗口底部附近：出现
    fireEvent.mouseMove(viewer, { clientY: window.innerHeight - 10 });
    expect(viewer.querySelector('.viewer-bar').className).not.toContain('hidden');

    // 移出窗口：再次隐藏
    fireEvent.mouseLeave(viewer);
    expect(viewer.querySelector('.viewer-bar').className).toContain('hidden');
  });

  test('左右翻页按钮默认隐藏，鼠标移到对应边缘附近才显示', () => {
    renderViewer();
    const viewer = screen.getByRole('dialog', { name: '大图查看器' });
    const stage = viewer.querySelector('.viewer-stage');
    const prevBtn = screen.getByRole('button', { name: '上一张' });
    const nextBtn = screen.getByRole('button', { name: '下一张' });

    expect(prevBtn.className).not.toContain('visible');
    expect(nextBtn.className).not.toContain('visible');

    // 鼠标在画面中间：两边都保持隐藏
    fireEvent.mouseMove(stage, { clientX: Math.round(window.innerWidth / 2) });
    expect(prevBtn.className).not.toContain('visible');
    expect(nextBtn.className).not.toContain('visible');

    // 鼠标移到左边缘附近：只显示上一张
    fireEvent.mouseMove(stage, { clientX: 24 });
    expect(prevBtn.className).toContain('visible');
    expect(nextBtn.className).not.toContain('visible');

    // 鼠标移到右边缘附近：只显示下一张
    fireEvent.mouseMove(stage, { clientX: window.innerWidth - 24 });
    expect(prevBtn.className).not.toContain('visible');
    expect(nextBtn.className).toContain('visible');

    // 鼠标离开舞台：再次全部隐藏
    fireEvent.mouseLeave(stage);
    expect(prevBtn.className).not.toContain('visible');
    expect(nextBtn.className).not.toContain('visible');
  });

  test('收藏后按钮与卡片使用同一套实心红样式', async () => {
    window.electronAPI = {
      platform: 'darwin',
      invoke: jest.fn(async (channel) => {
        if (channel === 'load-favorites') {
          return { folders: [], albums: [], images: [{ path: '/A/a/1.jpg', name: '1.jpg' }] };
        }
        return { success: true };
      })
    };
    render(
      <ImageViewer images={IMAGES} initialIndex={0} title="套图" albumPath="/A/a" albumName="套图" onClose={jest.fn()} />
    );

    await waitFor(() => {
      const button = screen.getByRole('button', { name: '收藏' });
      expect(button.className).toContain('favorite-toggle');
      expect(button.className).toContain('favorited');
    });
  });

  test('顶部显示当前图片文件名，而不是文件夹名', async () => {
    renderViewer();
    const title = screen.getByText(/1\.jpg/);
    expect(title).toBeInTheDocument();
    expect(title.textContent).toContain('1 / 3');
  });

  test('底部按钮都有说明性 tooltip', async () => {
    renderViewer();
    await userEvent.keyboard('t');
    expect(screen.getByRole('button', { name: '复制文件' }).getAttribute('title')).toContain('⌘C');
    expect(screen.getByRole('button', { name: '复制路径' })).toHaveAttribute('title', '复制完整路径（⌥⌘C）');
    expect(screen.getByRole('button', { name: '旋转' })).toHaveAttribute('title', '旋转 90°（E / Q）');
    expect(screen.getByRole('button', { name: '移到废纸篓' }).getAttribute('title')).toContain('废纸篓');
  });

  test('最后一张的「下一张」不再禁用，点击会循环回第一张', async () => {
    window.electronAPI = {
      platform: 'darwin',
      invoke: jest.fn(async (channel) => {
        if (channel === 'load-favorites') return { folders: [], albums: [], images: [] };
        return { success: true };
      })
    };
    render(
      <ImageViewer
        images={IMAGES}
        initialIndex={2}
        title="套图"
        albumPath="/A/a"
        albumName="套图"
        onClose={jest.fn()}
      />
    );

    const next = screen.getByRole('button', { name: '下一张' });
    expect(next).not.toBeDisabled();
    await userEvent.click(next);
    await waitFor(() => expect(screen.getAllByText(/1 \/ 3/).length).toBeGreaterThan(0));
  });

  test('恢复旧版键位：A/D 翻页、Q/E 旋转、C 收藏、O 在 Finder 显示', async () => {
    const calls = [];
    window.electronAPI = {
      platform: 'darwin',
      invoke: jest.fn(async (channel) => {
        calls.push(channel);
        if (channel === 'load-favorites') return { folders: [], albums: [], images: [] };
        return { success: true };
      })
    };
    const { container } = render(
      <ImageViewer images={IMAGES} initialIndex={0} title="套图" albumPath="/A/a" albumName="套图" onClose={jest.fn()} />
    );
    const image = () => container.querySelector('.viewer-image, .viewer-pair img');

    await userEvent.keyboard('d');
    await waitFor(() => expect(screen.getAllByText(/2 \/ 3/).length).toBeGreaterThan(0));
    await userEvent.keyboard('a');
    await waitFor(() => expect(screen.getAllByText(/1 \/ 3/).length).toBeGreaterThan(0));

    await userEvent.keyboard('e');
    expect(image().style.transform).toContain('rotate(90deg)');
    await userEvent.keyboard('q');
    expect(image().style.transform).toContain('rotate(0deg)');

    await userEvent.keyboard('c');
    expect(calls).toContain('save-favorites');

    await userEvent.keyboard('o');
    expect(calls).toContain('show-in-folder');
  });

  test('裸 Backspace 不关闭或删除，Del 和 ⌘⌫ 确认一次且不误关', async () => {
    const { onClose } = renderViewer();
    const confirm = mockConfirmDialog().mockResolvedValue(false);
    await userEvent.keyboard('{Backspace}');
    fireEvent.keyDown(document.activeElement, { key: 'Delete', repeat: true });
    fireEvent.keyDown(document.activeElement, { key: 'Backspace', metaKey: true, repeat: true });
    expect(confirm).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.keyboard('{Delete}');
    expect(confirm).toHaveBeenCalledTimes(1);
    await userEvent.keyboard('{Meta>}{Backspace}{/Meta}');
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(onClose).not.toHaveBeenCalled();
  });

  test('Space 回传最后一张索引并恢复原焦点', async () => {
    const trigger = document.createElement('button');
    document.body.append(trigger);
    trigger.focus();
    const onClose = jest.fn();
    const { unmount } = render(<ImageViewer images={IMAGES} onClose={onClose} />);
    expect(screen.getByRole('dialog')).toHaveFocus();
    await userEvent.keyboard('{ArrowRight} ');
    expect(onClose).toHaveBeenCalledWith(1);
    unmount();
    expect(trigger).toHaveFocus();
    trigger.remove();
  });

  test('F 请求原生窗口全屏，关闭查看器不再切换全屏', async () => {
    renderViewer();
    await userEvent.keyboard('f{Escape}');
    expect(window.electronAPI.invoke.mock.calls.filter(([channel]) => channel === 'toggle-window-fullscreen')).toHaveLength(1);
  });

  test('R 是随机看下一张（不是旋转）', async () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.9);
    const { container } = render(
      <ImageViewer images={IMAGES} initialIndex={0} title="套图" albumPath="/A/a" albumName="套图" onClose={jest.fn()} />
    );
    const before = container.querySelector('.viewer-image, .viewer-pair img').style.transform;

    await userEvent.keyboard('r');
    await waitFor(() => expect(screen.getAllByText(/3 \/ 3/).length).toBeGreaterThan(0));
    expect(container.querySelector('.viewer-image, .viewer-pair img').style.transform).toBe(before);
    Math.random.mockRestore();
  });

  test('T 锁定底栏显示，隐藏后隔离 Tab，并允许再次靠近底边唤出', async () => {
    renderViewer();
    const viewer = screen.getByRole('dialog', { name: '大图查看器' });
    const bar = viewer.querySelector('.viewer-bar');
    expect(bar.inert).toBe(true);
    expect(screen.queryByRole('button', { name: '全屏' })).not.toBeInTheDocument();

    await userEvent.keyboard('t');
    fireEvent.mouseMove(viewer, { clientY: 50 });
    expect(bar.inert).toBe(false);
    screen.getByRole('button', { name: '全屏' }).focus();
    await userEvent.keyboard('t');
    expect(bar.inert).toBe(true);
    expect(viewer).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(bar.contains(document.activeElement)).toBe(false);
    fireEvent.mouseMove(viewer, { clientY: window.innerHeight - 10 });
    expect(bar.inert).toBe(true);
    fireEvent.mouseMove(viewer, { clientY: 50 });
    fireEvent.mouseMove(viewer, { clientY: window.innerHeight - 10 });
    expect(bar.inert).toBe(false);
  });
});

describe('查看器 · 单击逐级放大与双击实际像素', () => {
  const viewerOf = () => screen.getByRole('dialog', { name: '大图查看器' });
  const stageOf = () => viewerOf().querySelector('.viewer-stage');
  const zoomText = () => viewerOf().querySelector('.viewer-zoom').textContent;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, width: 600, height: 400
    });
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  const advance = (ms = 300) => act(() => jest.advanceTimersByTime(ms));
  const clickStage = (detail = 1) => {
    fireEvent.mouseDown(stageOf(), { button: 0, clientX: 300, clientY: 200, detail });
    fireEvent.mouseUp(stageOf(), { button: 0, clientX: 300, clientY: 200, detail });
  };
  const renderSettled = async (width = 600, height = 400) => {
    renderViewer();
    const image = viewerOf().querySelector('.viewer-image');
    Object.defineProperties(image, { naturalWidth: { value: width }, naturalHeight: { value: height } });
    await act(async () => fireEvent.load(image));
  };

  test('单击一次放大一档：适应 → 120%', async () => {
    await renderSettled();
    expect(zoomText()).toBe('适应');
    clickStage();
    expect(zoomText()).toBe('适应');
    advance();
    expect(zoomText()).toBe('120%');
  });

  test('连续单击继续变大：三下到 173%', async () => {
    await renderSettled();
    for (let count = 0; count < 3; count += 1) {
      clickStage();
      advance();
    }
    expect(zoomText()).toBe('173%');
  });

  test('双击不会额外单击放大，并可回到适应窗口', async () => {
    await renderSettled(1200, 800);
    const image = viewerOf().querySelector('.viewer-image');
    clickStage();
    clickStage(2);
    fireEvent.doubleClick(image, { clientX: 300, clientY: 200 });
    advance();
    expect(zoomText()).toBe('100%');
    expect(image.style.width).toBe('1200px');
    fireEvent.doubleClick(image, { clientX: 300, clientY: 200 });
    expect(zoomText()).toBe('适应');
    expect(image.style.width).toBe('600px');
  });

  test('适应窗口时拖动不会把图片拖出中心，也不放大', async () => {
    await renderSettled();
    fireEvent.mouseDown(stageOf(), { button: 0, clientX: 200, clientY: 200 });
    fireEvent.mouseMove(stageOf(), { clientX: 260, clientY: 200 });
    fireEvent.mouseUp(stageOf(), { button: 0, clientX: 260, clientY: 200 });
    advance();
    expect(zoomText()).toBe('适应');
    expect(viewerOf().querySelector('.viewer-image').style.transform).toContain('translate(0px, 0px)');
  });

  test('点在左右翻页箭头上只翻页，不放大', async () => {
    await renderSettled();
    const next = screen.getByRole('button', { name: '下一张' });
    fireEvent.mouseDown(next, { button: 0, clientX: 600, clientY: 300 });
    fireEvent.mouseUp(next, { button: 0, clientX: 600, clientY: 300 });
    fireEvent.click(next);
    advance();
    expect(screen.getByText(/2 \/ 3/)).toBeInTheDocument();
    expect(zoomText()).toBe('适应');
  });

  test('放大到上限 800% 后继续单击不再变大', async () => {
    await renderSettled();
    for (let count = 0; count < 15; count += 1) {
      clickStage();
      advance();
    }
    expect(zoomText()).toBe('800%');
  });

  test('长按超过 200ms 不算单击，不放大', async () => {
    await renderSettled();
    fireEvent.mouseDown(stageOf(), { button: 0, clientX: 200, clientY: 200 });
    advance(260);
    fireEvent.mouseUp(stageOf(), { button: 0, clientX: 200, clientY: 200 });
    advance();
    expect(zoomText()).toBe('适应');
  });

  test('＋/－ 按钮与单击同一档：＋ 到 120%，－ 回 100%', async () => {
    await renderSettled();
    fireEvent.keyDown(window, { key: 't' });
    fireEvent.click(screen.getByRole('button', { name: '放大' }));
    expect(zoomText()).toBe('120%');
    fireEvent.click(screen.getByRole('button', { name: '缩小' }));
    expect(zoomText()).toBe('100%');
  });
});

let activeOrientationProbe;
const prepareOrientationProbes = dimensions => {
  activeOrientationProbe = mockOrientationProbes(dimensions);
  return activeOrientationProbe;
};

afterEach(() => {
  activeOrientationProbe?.restore();
  activeOrientationProbe = null;
  window.localStorage.clear();
});

test.each(['V 键', '双页按钮'])('%s 切回单页时保留已点选的右图及其操作目标', async control => {
  const probe = prepareOrientationProbes();
  const { container } = renderViewer();
  const invoke = window.electronAPI.invoke;
  invoke.mockResolvedValue({ success: true });
  fireEvent.keyDown(window, { key: 'v' });
  await probe.complete('1.jpg', '2.jpg');
  fireEvent.click(container.querySelector('[data-viewer-page="right"] img'));
  if (control === 'V 键') fireEvent.keyDown(window, { key: 'v' });
  else {
    fireEvent.keyDown(window, { key: 't' });
    fireEvent.click(screen.getByRole('button', { name: '双页' }));
  }

  expect(screen.getByText(/2 \/ 3/)).toBeInTheDocument();
  expect(screen.queryByAltText('1.jpg')).not.toBeInTheDocument();
  fireEvent.load(screen.getByAltText('2.jpg'));
  await act(async () => {
    fireEvent.keyDown(window, { key: 'i' });
    fireEvent.keyDown(window, { key: 'c', metaKey: true });
    fireEvent.click(screen.getByRole('button', { name: '收藏' }));
  });
  expect(invoke).toHaveBeenCalledWith('get-image-metadata', IMAGES[1].path);
  expect(invoke).toHaveBeenCalledWith('copy-image-to-clipboard', IMAGES[1].path, 'file');
  expect(invoke).toHaveBeenCalledWith('save-favorites', expect.objectContaining({
    images: [expect.objectContaining({ path: IMAGES[1].path })]
  }), null);
});

test('双页只配对方向已确认的图片，走过单双页后可原样翻回', async () => {
  const probe = prepareOrientationProbes();
  const images = [...IMAGES, { path: '/A/a/4.jpg', name: '4.jpg' }];
  const { container } = renderViewer(jest.fn(), images);
  const right = () => container.querySelector('[data-viewer-page="right"] img');
  const press = key => fireEvent.keyDown(window, { key });
  press('v');
  expect(right()).toBeNull();
  await probe.complete('1.jpg');
  expect(right()).toBeNull();

  press('ArrowRight');
  await probe.complete('2.jpg', '3.jpg', '4.jpg');
  expect(right()).toHaveAttribute('alt', '3.jpg');
  press('ArrowRight');
  expect(screen.getByAltText('4.jpg')).toBeInTheDocument();
  press('ArrowLeft');
  expect(right()).toHaveAttribute('alt', '3.jpg');
  press('ArrowLeft');
  expect(screen.getByAltText('1.jpg')).toBeInTheDocument();
  expect(right()).toBeNull();
  press('ArrowRight');
  expect(screen.getByAltText('2.jpg')).toBeInTheDocument();
  expect(right()).toHaveAttribute('alt', '3.jpg');
});

test('双页判断自动旋转后的显示方向，而不是文件原始宽高', async () => {
  const probe = prepareOrientationProbes({ '2.jpg': [1000, 1000] });
  window.localStorage.setItem('photoViewerSettings', JSON.stringify({ autoRotateVerticalImages: true }));
  const { container } = renderViewer();
  fireEvent.keyDown(window, { key: 'v' });
  await probe.complete('1.jpg', '2.jpg');
  expect(container.querySelector('[data-viewer-page="right"]')).toBeNull();
  expect(container.querySelector('.viewer-image').style.transform).toContain('rotate(90deg)');
});

test.each(['false', 'reject'])('查看器内直接提示翻页加载失败（%s），重试后到下一张', async failure => {
  const loadMore = jest.fn();
  if (failure === 'false') loadMore.mockResolvedValueOnce(false);
  else loadMore.mockRejectedValueOnce(new Error('offline'));
  loadMore.mockResolvedValue(true);
  const props = { totalCount: IMAGES.length, hasMore: true, onLoadMore: loadMore };
  const { rerender } = renderViewer(jest.fn(), IMAGES.slice(0, 1), props);
  fireEvent.keyDown(window, { key: 'ArrowRight' });
  expect(await screen.findByRole('alert')).toHaveTextContent('加载后续图片失败');
  expect(screen.getByAltText('1.jpg')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(loadMore.mock.calls).toEqual([[1], [1]]);
  rerender(<ImageViewer images={IMAGES} {...props} hasMore={false} />);
  expect(screen.getByAltText('2.jpg')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('从已访问过的双页正向进入同一目标，再后退使用最近的实际跨页步长', async () => {
  const probe = prepareOrientationProbes();
  renderViewer();
  const press = key => fireEvent.keyDown(window, { key });
  const random = jest.spyOn(Math, 'random');
  try {
    press('v');
    await probe.complete('1.jpg', '2.jpg');
    random.mockReturnValue(0);
    press('r'); // 1 -> 2; 3 has no confirmed orientation yet.
    press('ArrowRight'); // 2 -> 3 as a single page.
    await probe.complete('3.jpg');
    press('r'); // 3 -> 1.
    press('ArrowRight'); // 1–2 -> 3.
    press('ArrowLeft'); // Return to 1–2, not the older one-page predecessor.
    expect(screen.getByText('· 1–2 / 3')).toBeInTheDocument();
  } finally {
    random.mockRestore();
  }
});

test('重试时目标已由刷新补齐，直接翻过去而不再请求旧页', async () => {
  const onLoadMore = jest.fn().mockResolvedValue(false);
  const props = { totalCount: IMAGES.length, hasMore: true, onLoadMore };
  const { rerender } = renderViewer(jest.fn(), IMAGES.slice(0, 1), props);
  fireEvent.keyDown(window, { key: 'ArrowRight' });
  await screen.findByRole('alert');
  rerender(<ImageViewer images={IMAGES} {...props} hasMore={false} />);
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(screen.getByAltText('2.jpg')).toBeInTheDocument();
  expect(onLoadMore).toHaveBeenCalledTimes(1);
});
