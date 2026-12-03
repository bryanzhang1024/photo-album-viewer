import React from 'react';
import { act, renderHook, render, screen, fireEvent, waitFor } from '@testing-library/react';
import useImageMultiSelection from '../../src/ui/hooks/useImageMultiSelection';
import VirtualGrid from '../../src/ui/components/VirtualGrid';
import GridCard from '../../src/ui/components/GridCard';

const items = ['a', 'b', 'c', 'd'].map(key => ({ key, path: `/photos/${key}.png` }));
const click = (extra = {}) => ({ metaKey: true, preventDefault: jest.fn(), ...extra });
const requestCopy = () => {
  const event = new CustomEvent('pav:copy-selection', { cancelable: true });
  act(() => window.dispatchEvent(event));
  return event;
};

beforeEach(() => {
  window.electronAPI.invoke.mockReset();
  window.electronAPI.invoke.mockImplementation(async (channel, paths) => ({ success: true, count: paths?.length }));
});

test('⌘点选增减，Shift 连选，复制顺序按显示顺序；普通单击交还原打开行为', async () => {
  const { result } = renderHook(() => useImageMultiSelection({ items, scopeKey: 'one' }));
  act(() => {
    result.current.handleClick('c', click());
    result.current.handleClick('a', click());
  });
  expect(result.current.selectedPaths).toEqual(['/photos/a.png', '/photos/c.png']);
  expect(requestCopy().defaultPrevented).toBe(true);
  await waitFor(() => expect(result.current.message).toBe('已复制 2 张原图'));
  expect(window.electronAPI.invoke).toHaveBeenCalledWith('copy-images-to-clipboard', ['/photos/a.png', '/photos/c.png']);
  act(() => result.current.handleClick('a', click()));
  expect([...result.current.selectedKeys]).toEqual(['c']);
  act(() => result.current.handleClick('d', click({ metaKey: false, shiftKey: true })));
  expect(result.current.selectedPaths).toEqual(['/photos/a.png', '/photos/b.png', '/photos/c.png', '/photos/d.png']);
  expect(result.current.handleClick('b', click({ metaKey: false }))).toBe(false);
});

test('无锚点 Shift 只选当前图；框选仅接受当前范围，清空后 ⌘C 不接管', () => {
  const { result } = renderHook(() => useImageMultiSelection({ items, scopeKey: 'one' }));
  act(() => result.current.handleClick('c', click({ metaKey: false, shiftKey: true })));
  expect(result.current.selectedPaths).toEqual(['/photos/c.png']);
  act(() => result.current.setBoxSelection(['d', 'a', 'folder', 'a']));
  expect(result.current.selectedPaths).toEqual(['/photos/a.png', '/photos/d.png']);
  act(() => result.current.clear());
  expect(requestCopy().defaultPrevented).toBe(false);
  expect(window.electronAPI.invoke).not.toHaveBeenCalled();
});

test('分页增加和滚动不丢选中，范围/排序/标签变化清空，查看器打开时不接管复制', () => {
  const { result, rerender } = renderHook(props => useImageMultiSelection(props), { initialProps: { items: items.slice(0, 2), scopeKey: 'one', enabled: true } });
  act(() => result.current.handleClick('a', click()));
  rerender({ items, scopeKey: 'one', enabled: true });
  expect(result.current.selectedPaths).toEqual(['/photos/a.png']);
  rerender({ items, scopeKey: 'one', enabled: false });
  expect(requestCopy().defaultPrevented).toBe(false);
  rerender({ items, scopeKey: 'two', enabled: true });
  expect(result.current.selectedPaths).toEqual([]);
});

test('输入框、可编辑区域保留文本复制；IPC 失败显示失败原因', async () => {
  const { result } = renderHook(() => useImageMultiSelection({ items, scopeKey: 'one' }));
  act(() => result.current.handleClick('b', click()));
  const { unmount } = render(<input aria-label="text" />);
  screen.getByLabelText('text').focus();
  expect(requestCopy().defaultPrevented).toBe(false);
  unmount();
  window.electronAPI.invoke.mockResolvedValue({ success: false, error: '图片已被移动' });
  expect(requestCopy().defaultPrevented).toBe(true);
  await waitFor(() => expect(result.current.message).toBe('复制失败：图片已被移动'));
});

test('多选 hook 不单独抢方向键或新增 Esc 层级，由原导航监听器负责交接', () => {
  const { result } = renderHook(() => useImageMultiSelection({ items, scopeKey: 'one' }));
  act(() => result.current.handleClick('c', click()));
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(result.current.selectedPaths).toEqual(['/photos/c.png']);
  const event = new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true });
  act(() => window.dispatchEvent(event));
  expect(result.current.selectedPaths).toEqual(['/photos/c.png']);
  expect(event.defaultPrevented).toBe(false);
});


const pointer = (target, type, x, y, options = {}) => fireEvent(target, new MouseEvent(type, {
  bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options
}));

function renderGrid({ initialFallbackKey = '', draggableImages = false } = {}) {
  const gridItems = [{ key: 'folder' }, ...items];
  jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(500);
  jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500);
  jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 10, top: 20 });
  const onOpen = jest.fn();
  const onFavorite = jest.fn();
  const onDrag = jest.fn();
  function Grid() {
    const [fallbackKey, setFallbackKey] = React.useState(initialFallbackKey);
    const selection = useImageMultiSelection({ items, scopeKey: 'one', fallbackKey, setFallbackKey });
    return (
      <>
        <input aria-label="搜索" />
        <VirtualGrid items={gridItems} selection={{ ...selection, clear: () => {
          selection.clear();
          setFallbackKey('');
        } }} renderItem={(item, width, coverHeight) => (
          <GridCard
            key={item.key}
            dataKey={item.key}
            selected={selection.selectedKeys.size ? selection.selectedKeys.has(item.key) : fallbackKey === item.key}
            name={item.key}
            width={width}
            coverHeight={coverHeight}
            onClick={event => {
              if (selection.handleClick(item.key, event)) setFallbackKey('');
              else onOpen(item.key);
            }}
            onDragStart={selection.selectedKeys.has(item.key) || (draggableImages && item.path) ? onDrag : undefined}
            onToggleFavorite={onFavorite}
          />
        )} />
        <output aria-label="多选项">{[...selection.selectedKeys].sort().join(',')}</output>
      </>
    );
  }
  const { container } = render(<Grid />);
  const card = key => container.querySelector(`[data-key="${key}"]`);
  const grid = screen.getByLabelText('文件网格');
  return {
    grid, card, onOpen, onFavorite, onDrag,
    box: () => container.querySelector('.grid-selection-box'),
    multiKeys: () => screen.getByLabelText('多选项').textContent,
    selected: () => Array.from(container.querySelectorAll('.grid-card.selected'), node => node.dataset.key)
  };
}

afterEach(() => jest.restoreAllMocks());

test.each([
  ['未选照片封面', 'a', '.grid-card-cover', 100],
  ['已选照片文字', 'a', '.grid-card-name', 350],
  ['已选照片底部留白', 'a', null, 375],
  ['子文件夹封面', 'folder', '.grid-card-cover', 100],
  ['网格空白', null, null, 25]
])('%s 可起框，光标移出后仍更新；松手不打开或清空选区', (area, key, selector, startY) => {
  const { grid, card, box, selected, onOpen } = renderGrid();
  if (key === 'a' && startY !== 100) fireEvent.click(card('a'), { metaKey: true });
  const origin = key ? (selector ? card(key).querySelector(selector) : card(key)) : grid;
  screen.getByRole('textbox', { name: '搜索' }).focus();
  const focus = jest.spyOn(grid, 'focus');
  pointer(origin, 'pointerdown', key === 'a' ? 280 : 40, startY);
  expect(grid).toHaveFocus();
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  pointer(window, 'pointermove', 600, 435);
  expect(box()).toBeInTheDocument();
  expect(selected()).toContain('a');
  expect(selected()).not.toContain('folder');

  pointer(window, 'pointerup', 600, 435);
  expect(box()).not.toBeInTheDocument();
  fireEvent.click(origin);
  expect(onOpen).not.toHaveBeenCalled();
  expect(selected()).toContain('a');

  pointer(grid, 'pointerdown', 15, 25);
  pointer(grid, 'pointerup', 15, 25);
  fireEvent.click(grid, { detail: 1 });
  expect(selected()).toEqual([]);
});

test.each(['.grid-card-cover', '.grid-card-name'])('未选照片 %s 移动 4px 后松手仍可单击打开', selector => {
  const { card, onOpen, box } = renderGrid();
  const origin = card('a').querySelector(selector);
  pointer(origin, 'pointerdown', 280, 100);
  pointer(origin, 'pointermove', 284, 100);
  expect(box()).not.toBeInTheDocument();
  pointer(origin, 'pointerup', 284, 100);
  fireEvent.click(origin, { detail: 1 });
  expect(onOpen).toHaveBeenCalledWith('a');
});

test('心形、右键和 Ctrl+左键均不起框，心形也不会拖出已选原图', () => {
  const { card, box, selected, onFavorite, onDrag } = renderGrid();
  fireEvent.click(card('a'), { metaKey: true });
  const cover = card('a').querySelector('.grid-card-cover');
  const heart = card('a').querySelector('button');
  pointer(heart, 'pointerdown', 280, 100);
  pointer(window, 'pointermove', 480, 150);
  // Chromium 的 dragstart 可以以 draggable 父节点为目标，而不是按下的按钮。
  fireEvent.dragStart(cover);
  expect(onDrag).not.toHaveBeenCalled();
  pointer(heart, 'pointerup', 480, 150);
  fireEvent.click(heart);
  expect(onFavorite).toHaveBeenCalledTimes(1);

  for (const options of [{ ctrlKey: true }, { button: 2 }]) {
    pointer(card('b'), 'pointerdown', 40, 420, options);
    pointer(window, 'pointermove', 480, 450);
    pointer(window, 'pointerup', 480, 450, options);
    expect(box()).not.toBeInTheDocument();
    expect(selected()).toEqual(['a']);
  }
});

test('滚动以内容坐标延伸选框，命中新增行而且不挪动起点', () => {
  const { grid, card, box, selected } = renderGrid();
  pointer(card('a').querySelector('.grid-card-cover'), 'pointerdown', 280, 100);
  pointer(grid, 'pointermove', 480, 150);
  expect(selected()).toEqual(['a']);
  expect(box()).toHaveStyle({ top: '80px', height: '50px' });

  grid.scrollTop = 350;
  fireEvent.scroll(grid);
  expect(selected()).toEqual(['a', 'c']);
  expect(box()).toHaveStyle({ top: '80px', height: '400px' });
  pointer(grid, 'pointermove', 480, 200);
  expect(box()).toHaveStyle({ top: '80px', height: '450px' });
  pointer(grid, 'pointerup', 480, 200);
  expect(box()).not.toBeInTheDocument();
});

test('Esc 仅在框选中拦截并恢复原选区和 Shift 锚点', () => {
  const { grid, card, box, selected, onOpen } = renderGrid();
  fireEvent.click(card('a'), { metaKey: true });
  fireEvent.click(card('c'), { metaKey: true });
  const appEsc = jest.fn();
  window.addEventListener('keydown', appEsc);
  try {
    const escape = () => fireEvent.keyDown(grid, { key: 'Escape' });
    expect(escape()).toBe(true);
    expect(appEsc).toHaveBeenCalledTimes(1);

    const origin = card('b').querySelector('.grid-card-cover');
    pointer(origin, 'pointerdown', 40, 420);
    pointer(window, 'pointermove', 150, 450);
    expect(selected()).toEqual(['b']);
    expect(escape()).toBe(false);
    expect(appEsc).toHaveBeenCalledTimes(1);
    expect(selected()).toEqual(['a', 'c']);
    expect(box()).not.toBeInTheDocument();

    pointer(window, 'pointermove', 480, 460);
    expect(selected()).toEqual(['a', 'c']);
    pointer(window, 'pointerup', 480, 460);
    fireEvent.click(origin, { detail: 1 });
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(card('d'), { shiftKey: true });
    expect(selected()).toEqual(['c', 'd']);
    expect(escape()).toBe(true);
    expect(appEsc).toHaveBeenCalledTimes(2);
  } finally {
    window.removeEventListener('keydown', appEsc);
  }
});

test('⌘框选可从未选的可拖出封面起框，连续框选不相邻的照片', () => {
  const { card, grid, selected, onDrag, onOpen } = renderGrid({ draggableImages: true });
  const cover = card('a').querySelector('.grid-card-cover');
  pointer(cover, 'pointerdown', 280, 100, { metaKey: true });
  pointer(window, 'pointermove', 480, 150, { metaKey: true });
  fireEvent.dragStart(cover);
  expect(onDrag).not.toHaveBeenCalled();
  pointer(window, 'pointerup', 480, 150);
  fireEvent.click(cover);
  expect(onOpen).not.toHaveBeenCalled();
  expect(selected()).toEqual(['a']);

  pointer(grid, 'pointerdown', 40, 420, { metaKey: true });
  pointer(window, 'pointermove', 150, 450, { metaKey: true });
  pointer(window, 'pointerup', 150, 450, { metaKey: true });
  expect(selected()).toEqual(['a', 'b']);
});

test('⌘框选从同一份起框选区反选，移出已选照片时恢复', () => {
  const { grid, card, selected } = renderGrid();
  fireEvent.click(card('a'), { metaKey: true });
  pointer(grid, 'pointerdown', 15, 25, { metaKey: true });
  pointer(window, 'pointermove', 480, 450, { metaKey: true });
  expect(selected()).toEqual(['b', 'c']);
  pointer(window, 'pointermove', 150, 450, { metaKey: true });
  expect(selected()).toEqual(['a', 'b']);
  pointer(window, 'pointerup', 150, 450, { metaKey: true });
});

test('⌘框选以单图高亮为基线，框入取消高亮，框到别处则保留原图', () => {
  const { grid, selected, multiKeys } = renderGrid({ initialFallbackKey: 'a' });
  expect(selected()).toEqual(['a']);
  expect(multiKeys()).toBe('');
  pointer(grid, 'pointerdown', 509, 25, { metaKey: true });
  pointer(window, 'pointermove', 280, 150, { metaKey: true });
  expect(selected()).toEqual([]);
  expect(requestCopy().defaultPrevented).toBe(false);
  pointer(window, 'pointermove', 280, 450, { metaKey: true });
  expect(selected()).toEqual(['c']);
  pointer(window, 'pointermove', 505, 450, { metaKey: true });
  expect(selected()).toEqual(['a']);
  pointer(window, 'pointerup', 505, 450, { metaKey: true });
});

test.each([
  ['有效', 'a', ['a', 'b']],
  ['不在可选范围内', 'folder', ['b']]
])('单图高亮 %s 时 ⌘框选另一片', (label, initialFallbackKey, expected) => {
  const { grid, selected } = renderGrid({ initialFallbackKey });
  pointer(grid, 'pointerdown', 40, 420, { metaKey: true });
  pointer(window, 'pointermove', 150, 450, { metaKey: true });
  pointer(window, 'pointerup', 150, 450, { metaKey: true });
  expect(selected()).toEqual(expected);
});

test('⌘框选按 Esc 恢复原选区与 Shift 锚点，松手不清空或打开', () => {
  const { grid, card, box, selected, onOpen } = renderGrid();
  fireEvent.click(card('a'), { metaKey: true });
  fireEvent.click(card('c'), { metaKey: true });
  pointer(grid, 'pointerdown', 509, 25, { metaKey: true });
  pointer(window, 'pointermove', 280, 450, { metaKey: true });
  expect(selected()).toEqual([]);
  expect(fireEvent.keyDown(grid, { key: 'Escape' })).toBe(false);
  expect(selected()).toEqual(['a', 'c']);
  expect(box()).not.toBeInTheDocument();
  pointer(window, 'pointermove', 150, 450);
  pointer(window, 'pointerup', 150, 450);
  fireEvent.click(grid);
  expect(selected()).toEqual(['a', 'c']);
  expect(onOpen).not.toHaveBeenCalled();
  fireEvent.click(card('d'), { shiftKey: true });
  expect(selected()).toEqual(['c', 'd']);
});

test('只有单图高亮时，Esc 恢复高亮而不把它变成多选项', () => {
  const { grid, card, selected, multiKeys } = renderGrid({ initialFallbackKey: 'a' });
  pointer(grid, 'pointerdown', 509, 25, { metaKey: true });
  pointer(window, 'pointermove', 280, 150, { metaKey: true });
  expect(selected()).toEqual([]);
  fireEvent.keyDown(grid, { key: 'Escape' });
  pointer(window, 'pointerup', 280, 150);
  expect(multiKeys()).toBe('');
  expect(selected()).toEqual(['a']);
  pointer(card('c'), 'pointerdown', 280, 420, { shiftKey: true });
  pointer(card('c'), 'pointerup', 280, 420, { shiftKey: true });
  fireEvent.click(card('c'), { shiftKey: true });
  expect(selected()).toEqual(['a', 'b', 'c']);
});

test('⌘在起框时锁定，松开后继续拖曳和滚动仍按起框选区反选', () => {
  const { grid, card, box, selected } = renderGrid();
  fireEvent.click(card('a'), { metaKey: true });
  fireEvent.click(card('b'), { metaKey: true });
  pointer(grid, 'pointerdown', 280, 100, { metaKey: true });
  pointer(window, 'pointermove', 480, 150, { metaKey: true });
  expect(selected()).toEqual(['b']);
  pointer(window, 'pointermove', 480, 200);
  expect(selected()).toEqual(['b']);
  grid.scrollTop = 350;
  fireEvent.scroll(grid);
  expect(box()).toHaveStyle({ top: '80px', height: '450px' });
  expect(selected()).toEqual(['b', 'c']);
  pointer(window, 'pointerup', 480, 200);
});

test('空白处 ⌘/Shift 单击保留选区，普通单击仍清空', () => {
  const { grid, card, box, selected } = renderGrid();
  fireEvent.click(card('a'), { metaKey: true });
  for (const options of [{ metaKey: true }, { shiftKey: true }, {}]) {
    pointer(grid, 'pointerdown', 15, 25, options);
    pointer(grid, 'pointermove', 19, 25, options);
    expect(box()).not.toBeInTheDocument();
    pointer(grid, 'pointerup', 19, 25, options);
    fireEvent.click(grid, options);
    expect(selected()).toEqual(options.metaKey || options.shiftKey ? ['a'] : []);
  }
});

test.each([
  [{ metaKey: true }, 'b', 40, ['a']],
  [{ shiftKey: true }, 'c', 280, ['a', 'b', 'c']]
])('⌘框选后，卡片移动 4px 仍走修饰键单击（%j）', (options, key, x, expected) => {
  const { grid, card, box, selected, onOpen } = renderGrid();
  fireEvent.click(card('a'), { metaKey: true });
  pointer(grid, 'pointerdown', 40, 420, { metaKey: true });
  pointer(window, 'pointermove', 150, 450);
  pointer(window, 'pointerup', 150, 450);
  expect(selected()).toEqual(['a', 'b']);

  const cover = card(key).querySelector('.grid-card-cover');
  pointer(cover, 'pointerdown', x, 420, options);
  pointer(cover, 'pointermove', x + 4, 420, options);
  expect(box()).not.toBeInTheDocument();
  pointer(cover, 'pointerup', x + 4, 420, options);
  fireEvent.click(cover, options);
  expect(selected()).toEqual(expected);
  expect(onOpen).not.toHaveBeenCalled();
});

test('⌘从已选封面拖动仍保留原生导出，不开启选框', () => {
  const { card, box, selected, onDrag } = renderGrid({ draggableImages: true });
  fireEvent.click(card('a'), { metaKey: true });
  const cover = card('a').querySelector('.grid-card-cover');
  pointer(cover, 'pointerdown', 280, 100, { metaKey: true });
  pointer(window, 'pointermove', 480, 450, { metaKey: true });
  fireEvent.dragStart(cover);
  expect(onDrag).toHaveBeenCalledTimes(1);
  expect(box()).not.toBeInTheDocument();
  expect(selected()).toEqual(['a']);
});

test('⌘框选取消最后一张图后，Shift 单击不再沿用旧锚点', () => {
  const { grid, card, selected } = renderGrid();
  fireEvent.click(card('a'), { metaKey: true });
  pointer(grid, 'pointerdown', 509, 25, { metaKey: true });
  pointer(window, 'pointermove', 280, 150, { metaKey: true });
  pointer(window, 'pointerup', 280, 150, { metaKey: true });
  expect(selected()).toEqual([]);
  pointer(card('c'), 'pointerdown', 280, 420, { shiftKey: true });
  pointer(card('c'), 'pointerup', 280, 420, { shiftKey: true });
  fireEvent.click(card('c'), { shiftKey: true });
  expect(selected()).toEqual(['c']);
});

test('复制路径使用所选顺序，显示进度，新的原图复制覆盖旧反馈', async () => {
  const { result } = renderHook(() => useImageMultiSelection({ items, scopeKey: 'one' }));
  let finish;
  window.electronAPI.invoke.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  act(() => result.current.setBoxSelection(['c', 'a']));
  const event = new CustomEvent('pav:copy-selection-path', { cancelable: true });
  act(() => window.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(true);
  expect(window.electronAPI.invoke).toHaveBeenCalledWith('copy-paths-to-clipboard', ['/photos/a.png', '/photos/c.png']);
  expect(result.current.message).toBe('正在复制路径…');
  requestCopy();
  await waitFor(() => expect(result.current.message).toBe('已复制 2 张原图'));
  await act(async () => finish({ success: false, error: '旧请求' }));
  expect(result.current.message).toBe('已复制 2 张原图');
});

test('复制路径不接管输入框或弹层；右键入口显示复制失败', async () => {
  const { result } = renderHook(() => useImageMultiSelection({ items, scopeKey: 'one' }));
  act(() => result.current.setBoxSelection(['a']));
  const request = () => window.dispatchEvent(new CustomEvent('pav:copy-selection-path', { cancelable: true }));
  const { rerender, unmount } = render(<input aria-label="text" />);
  screen.getByLabelText('text').focus();
  act(() => expect(request()).toBe(true));
  rerender(<div role="dialog" />);
  act(() => expect(request()).toBe(true));
  expect(window.electronAPI.invoke).not.toHaveBeenCalled();
  unmount();
  window.electronAPI.invoke.mockResolvedValueOnce({ success: false, error: '路径不存在' });
  await act(async () => result.current.copyPathsToClipboard(['/photos/album']));
  expect(result.current.message).toBe('复制失败：路径不存在');
});
