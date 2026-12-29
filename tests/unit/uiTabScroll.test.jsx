import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from '../../src/ui/App';
import { openSidebarLibrary } from '../helpers/sidebarLibrary';


const SOURCE = { sourceId: 'scroll-source', label: '滚动测试', rootPath: '/scroll-fixture' };
const folder = (relativePath = '') => ({ kind: 'folder', sourceId: SOURCE.sourceId, relativePath });
const sets = Array.from({ length: 180 }, (_, i) => ({ id: `set-${i}`, displayName: `套图${String(i).padStart(3, '0')}`, imageCount: 1 }));
let removed = new Set();
let pageCap = Infinity;
let photoTotal = 300;
let photoCap = Infinity;

function installMock(locations) {
  localStorage.setItem('pav.tabs.v1', JSON.stringify({ tabs: locations.map(location => ({ history: [location], historyIndex: 0 })), activeIndex: 0 }));
  const invoke = jest.fn(async (channel, payload, pageOptions) => {
    if (channel === 'load-source-roots-v1') return { ok: true, data: { sources: [SOURCE] } };
    if (channel === 'get-directory-level-v1') {
      const directMedia = Array.from({ length: 180 }, (_, i) => ({ name: `${String(i).padStart(3, '0')}.jpg`, relativePath: `${payload.ref.relativePath ? `${payload.ref.relativePath}/` : ''}${String(i).padStart(3, '0')}.jpg`, size: 30, mtimeMs: 1 })).filter((_, i) => !removed.has(i));
      return { ok: true, data: { locator: { ...payload, absolutePath: SOURCE.rootPath }, facts: { childDirectoryCount: 0, directMediaCount: directMedia.length }, children: [], directMedia, approximate: { coverSamples: [] } } };
    }
    if (channel === 'list-directory-files-v1') return { success: true, files: [] };
    if (channel === 'load-favorites') return { folders: [], albums: [], images: [] };
    if (channel === 'cos-get-status') return { state: 'ready', summary: { setCount: sets.length }, roots: [] };
    if (channel === 'cos-get-set') return { displayName: '照片套图', locations: [] };
    if (channel === 'cos-get-set-images') {
      const images = Array.from({ length: photoTotal }, (_, i) => ({ path: `/cos/${i}.jpg`, name: `${i}.jpg`, size: 20, lastModified: 1 }));
      return { images: images.slice(pageOptions.offset, pageOptions.offset + Math.min(pageOptions.limit, photoCap)), totalCount: photoTotal, hasMore: pageOptions.offset + Math.min(pageOptions.limit, photoCap) < photoTotal };
    }
    if (channel === 'cos-list-sets') return { items: sets.slice(payload.offset, payload.offset + Math.min(payload.limit, pageCap)), total: sets.length };
    if (channel === 'cos-list-cosers') {
      const items = sets.slice(payload.offset, payload.offset + payload.limit).map((set) => ({
        id: set.id, name: `${payload.query || '署名'} ${set.displayName}`, setCount: 2, liked: payload.likedOnly
      }));
      return { items, total: sets.length, likedCount: sets.length };
    }
    return { ok: true, data: {} };
  });
  window.electronAPI = { invoke, platform: 'darwin' };
  return invoke;
}

function viewport() { return document.querySelector('main .folder-scroll'); }
async function ready(label = '文件网格') {
  return screen.findByLabelText(label);
}
function scroll(top) {
  fireEvent.scroll(viewport(), { target: { scrollTop: top } });
}
async function enterSearch(value, input = screen.getByRole('searchbox')) {
  fireEvent.change(input, { target: { value } });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 170)); });
}
async function switchTab(index, label = '文件网格') {
  fireEvent.click(screen.getAllByRole('tab')[index]);
  await ready(label);
}

beforeEach(() => {
  localStorage.clear();
  removed = new Set();
  pageCap = Infinity;
  photoTotal = 300;
  photoCap = Infinity;
  jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900);
  jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500);
  jest.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function () {
    return Number.parseFloat(this.querySelector('.folder-scroll-inner')?.style.height) || 500;
  });
});
afterEach(() => jest.restoreAllMocks());

test.each([
  { key: ']', code: 'BracketRight', metaKey: true, shiftKey: true },
  { key: 'e', code: 'KeyE' },
  { key: 'q', code: 'KeyQ' }
])('同一目录的两个标签分别保留位置；鼠标和 %j 切换均可', async (shortcut) => {
  installMock([folder(), folder()]);
  render(<App />);
  await ready();
  scroll(1600);
  await switchTab(1);
  expect(viewport().scrollTop).toBe(0);
  scroll(2800);
  await switchTab(0);
  expect(viewport().scrollTop).toBe(1600);
  fireEvent.keyDown(window, shortcut);
  await waitFor(() => expect(screen.getAllByRole('tab')[1]).toHaveAttribute('aria-selected', 'true'));
  await waitFor(() => expect(viewport().scrollTop).toBe(2800));
});

test('不同目录切走再回来，列表位置与对应可见行一起恢复', async () => {
  localStorage.setItem('photoViewerSettings', JSON.stringify({ defaultViewMode: 'list' }));
  installMock([folder('A'), folder('B')]);
  render(<App />);
  await ready('文件列表');
  scroll(1800);
  await switchTab(1, '文件列表');
  scroll(3400);
  await switchTab(0, '文件列表');
  expect(viewport().scrollTop).toBe(1800);
  expect(viewport().querySelector('[data-key="image:A/052.jpg"]')).toBeTruthy();
  await switchTab(1, '文件列表');
  expect(viewport().scrollTop).toBe(3400);
});

test('署名的滚动位置按筛选和搜索词分别恢复', async () => {
  installMock([{ kind: 'cos-cosers' }]);
  render(<App />);
  await ready();
  scroll(1000);
  fireEvent.click(screen.getByRole('button', { name: /^已置顶 \d/ }));
  await ready();
  expect(viewport().scrollTop).toBe(0);
  scroll(1700);

  if (!screen.queryByRole('searchbox')) fireEvent.click(screen.getByRole('button', { name: '搜索' }));
  const search = screen.getByRole('searchbox');
  await enterSearch('Alice', search);
  await ready();
  expect(viewport().scrollTop).toBe(0);
  scroll(2300);

  fireEvent.change(search, { target: { value: '' } });
  await ready();
  await waitFor(() => expect(viewport().scrollTop).toBe(1700));
  fireEvent.click(screen.getByRole('button', { name: '全部' }));
  await ready();
  await waitFor(() => expect(viewport().scrollTop).toBe(1000));
  fireEvent.click(screen.getByRole('button', { name: /^已置顶 \d/ }));
  await enterSearch('Alice');
  await ready();
  await waitFor(() => expect(viewport().scrollTop).toBe(2300));
});

test.each([Infinity, 60])('COS 多页恢复，服务端每次最多 %s 条', async (cap) => {
  pageCap = cap;
  const invoke = installMock([{ kind: 'cos-sets', viewKind: 'all' }, folder()]);
  render(<App />);
  await ready();
  scroll(viewport().scrollHeight - 500);
  await waitFor(() => expect(invoke.mock.calls.some(([channel, arg]) => channel === 'cos-list-sets' && arg.offset === 60)).toBe(true));
  await act(async () => {});
  scroll(6200);
  await switchTab(1);
  scroll(800);
  await switchTab(0);
  await waitFor(() => expect(viewport().scrollTop).toBe(6200));
  expect(viewport().querySelector('[data-key="set-100"]')).toBeTruthy();
});

test('标签里的搜索结果位置能恢复，不因切换而清空搜索、套用到其他内容', async () => {
  installMock([folder(), folder('B')]);
  render(<App />);
  await ready();
  await enterSearch('.jpg');
  await ready();
  scroll(1500);
  await switchTab(1);
  expect(screen.getByRole('searchbox')).toHaveValue('');
  await switchTab(0);
  expect(screen.getByRole('searchbox')).toHaveValue('.jpg');
  expect(viewport().scrollTop).toBe(1500);
});

test('原锚点已删除时，恢复到附近有效位置，不空白、不越界', async () => {
  installMock([folder(), folder('B')]);
  render(<App />);
  await ready();
  scroll(1600);
  await switchTab(1);
  removed = new Set([25, 26, 27, 28, 29]);
  await switchTab(0);
  expect(viewport().scrollTop).toBeGreaterThan(1000);
  expect(viewport().scrollTop).toBeLessThan(viewport().scrollHeight);
  expect(viewport().querySelectorAll('.grid-card').length).toBeGreaterThan(0);
});


test('COS 套内照片的独立分页同样恢复到第一批 120 张之后', async () => {
  installMock([{ kind: 'cos-set', setId: 'photo-set', name: '照片套图' }, folder()]);
  render(<App />);
  await ready();
  const height = viewport().scrollHeight;
  scroll(height - 500);
  await waitFor(() => expect(viewport().scrollHeight).toBeGreaterThan(height));
  scroll(10500);
  await switchTab(1);
  await switchTab(0);
  await waitFor(() => expect(viewport().scrollTop).toBe(10500));
  expect(viewport().querySelector('[data-key="/cos/180.jpg"]')).toBeTruthy();
});


test('套内超过 1000 张时，分批补足 IPC 上限之外的数据再恢复', async () => {
  photoTotal = 1500;
  photoCap = 1000;
  installMock([{ kind: 'cos-set', setId: 'large-set', name: '大套图' }, folder()]);
  render(<App />);
  await ready();
  for (let i = 0; i < 9; i++) {
    const height = viewport().scrollHeight;
    scroll(height - 500);
    await waitFor(() => expect(viewport().scrollHeight).toBeGreaterThan(height));
  }
  scroll(61000);
  await switchTab(1);
  await switchTab(0);
  await waitFor(() => expect(viewport().scrollTop).toBe(61000));
  expect(viewport().querySelector('[data-key="/cos/1040.jpg"]')).toBeTruthy();
});

test('人物套图连翻后返回出发时的滚动位置，而不是最后一套的位置', async () => {
  const entity = { id: 'person:a', name: 'A', liked: true, setCount: 180, coverMediaId: null };
  const invoke = installMock([{ kind: 'cos-sets', viewKind: 'cosers', entity }]);
  const original = invoke.getMockImplementation();
  invoke.mockImplementation((channel, ...args) => channel === 'cos-list-set-ids' ? Promise.resolve(sets.map(s => s.id)) : original(channel, ...args));
  render(<App />);
  await ready();
  scroll(1600);
  const card = await waitFor(() => {
    const visibleCard = document.querySelector('main [data-key="set-30"]');
    expect(visibleCard).toBeInTheDocument();
    return visibleCard;
  });
  fireEvent.click(card);
  await waitFor(() => expect(screen.getByRole('button', { name: '下一套' })).toBeEnabled());
  fireEvent.keyDown(window, { key: 'd' });
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('cos-get-set-images', 'set-31', expect.anything()));
  fireEvent.keyDown(window, { key: 'Escape' });
  await ready();
  await waitFor(() => expect(viewport().scrollTop).toBe(1600));
  expect(invoke).toHaveBeenCalledWith('cos-list-set-ids', {
    sortBy: 'intakeAt', sortDirection: 'desc', coserId: entity.id
  });
});

function personSortSelect() {
  return screen.getByRole('combobox', { name: '排序' });
}

test('同人物两标签的排序选择与滚动上下文互不串用', async () => {
  const location = { kind: 'cos-sets', viewKind: 'cosers', entity: { id: 'person:a', name: 'A' } };
  installMock([location, location]);render(<App />);await ready();
  expect(personSortSelect()).toHaveValue('intakeAt');
  await switchTab(1);fireEvent.change(personSortSelect(), { target: { value: 'imageCount' } });
  await switchTab(0);expect(personSortSelect()).toHaveValue('intakeAt');
  await switchTab(1);expect(personSortSelect()).toHaveValue('imageCount');
});

function quit(view) {
  fireEvent(window, new Event('beforeunload'));
  view.unmount();
}

test.each(['grid', 'list'])('退出再启动恢复同目录双标签的独立位置（%s）', async mode => {
  localStorage.setItem('photoViewerSettings', JSON.stringify({ defaultViewMode: mode }));
  installMock([folder(), folder()]);
  const label = mode === 'grid' ? '文件网格' : '文件列表';
  let view = render(<App />); await ready(label); scroll(1600);
  await switchTab(1, label); scroll(2800);
  // 不派发最后一次 scroll，退出必须读真实 DOM。
  viewport().scrollTop = 2900;
  quit(view);
  view = render(<App />); await ready(label);
  await waitFor(() => expect(viewport().scrollTop).toBe(2900));
  await switchTab(0, label);
  await waitFor(() => expect(viewport().scrollTop).toBe(1600));
});

test('退出重启保留搜索与位置，并删除已关闭标签的存档', async () => {
  installMock([folder(), folder('B')]);
  const view = render(<App />); await ready();
  await enterSearch('.jpg'); await ready(); scroll(1500);
  quit(view);
  render(<App />); await ready();
  expect(screen.getByRole('searchbox')).toHaveValue('.jpg');
  await waitFor(() => expect(viewport().scrollTop).toBe(1500));
  fireEvent.click(screen.getAllByRole('tab')[1].closest('.tab-row').querySelector('.tab-close'));
  fireEvent(window, new Event('beforeunload'));
  expect(JSON.parse(localStorage.getItem('pav.tabs.v1')).tabs).toHaveLength(1);
});

test('重启后同人物不同排序的标签保持各自的排序和位置', async () => {
  const location = { kind: 'cos-sets', viewKind: 'cosers', entity: { id: 'person:a', name: 'A' } };
  installMock([location, location]);
  const view = render(<App />); await ready(); scroll(1600);
  await switchTab(1); fireEvent.change(personSortSelect(), { target: { value: 'imageCount' } });
  await ready(); scroll(1800); quit(view);
  render(<App />); await ready();
  expect(personSortSelect()).toHaveValue('imageCount');
  await waitFor(() => expect(viewport().scrollTop).toBe(1800));
  await switchTab(0);
  expect(personSortSelect()).toHaveValue('intakeAt');
  await waitFor(() => expect(viewport().scrollTop).toBe(1600));
});

test('COS 深分页在进程会话重建后仍补齐数据并恢复', async () => {
  pageCap = 60;
  installMock([{ kind: 'cos-sets', viewKind: 'all' }]);
  const view = render(<App />); await ready();
  scroll(viewport().scrollHeight - 500);
  await waitFor(() => expect(viewport().scrollHeight).toBeGreaterThan(5000));
  scroll(6200); quit(view);
  render(<App />); await ready();
  await waitFor(() => expect(viewport().scrollTop).toBe(6200));
  expect(viewport().querySelector('[data-key="set-100"]')).toBeTruthy();
});

test('COS 超过1000张的照片退出重启后仍补齐并恢复', async () => {
  photoTotal = 1500; photoCap = 1000;
  installMock([{ kind: 'cos-set', setId: 'large-set', name: '大套图' }]);
  const view = render(<App />); await ready();
  for (let i = 0; i < 9; i++) {
    const height = viewport().scrollHeight;
    scroll(height - 500);
    await waitFor(() => expect(viewport().scrollHeight).toBeGreaterThan(height));
  }
  scroll(61000); quit(view);
  render(<App />); await ready();
  await waitFor(() => expect(viewport().scrollTop).toBe(61000));
  expect(viewport().querySelector('[data-key="/cos/1040.jpg"]')).toBeTruthy();
});

test('滚动期间会保存位置，无须依赖退出事件；写入失败仍可切标签', async () => {
  installMock([folder(), folder()]);
  const view = render(<App />); await ready(); scroll(1600);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
  const saved = localStorage.getItem('pav.tabs.v1');
  // 模拟突然结束：保留已经落盘的值，忽略卸载时补写。
  const writer = jest.spyOn(window.localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  await switchTab(1); scroll(2800); await switchTab(0);
  expect(viewport().scrollTop).toBe(1600);
  expect(await screen.findByText(/无法保存浏览会话/)).toBeVisible();
  view.unmount(); writer.mockRestore();
  localStorage.setItem('pav.tabs.v1', saved);
  render(<App />); await ready();
  await waitFor(() => expect(viewport().scrollTop).toBe(1600));
});

test('连续切标签合并保存，落盘的是最终标签与各标签最后位置', async () => {
  jest.useFakeTimers();
  try {
    installMock([folder(), folder('B')]);
    const view = render(<App />);
    await ready();
    act(() => jest.advanceTimersByTime(300));
    const writer = jest.spyOn(window.localStorage, 'setItem');
    const sessionWrites = () => writer.mock.calls.filter(([key]) => key === 'pav.tabs.v1');
    const clickTab = (index) => act(async () => {
      fireEvent.click(screen.getAllByRole('tab')[index]);
    });

    scroll(1600);
    await clickTab(1);
    scroll(2800);
    await clickTab(0);
    await clickTab(1);
    act(() => jest.advanceTimersByTime(249));
    expect(sessionWrites()).toHaveLength(0);
    act(() => jest.advanceTimersByTime(1));
    expect(sessionWrites()).toHaveLength(1);
    const saved = JSON.parse(sessionWrites()[0][1]);
    expect(saved.activeIndex).toBe(1);
    expect(saved.tabs.map(tab => tab.browsing.memories[0][2].grid.top)).toEqual([1600, 2800]);
    view.unmount();
  } finally {
    jest.useRealTimers();
  }
});

test('会话写入恢复后立即清除上一次的保存失败提示', async () => {
  installMock([folder()]);
  render(<App />);
  await ready();
  const writer = jest.spyOn(window.localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  try {
    act(() => window.dispatchEvent(new Event('pagehide')));
    expect(screen.getByText(/无法保存浏览会话/)).toBeVisible();
  } finally {
    writer.mockRestore();
  }
  act(() => window.dispatchEvent(new Event('pagehide')));
  expect(screen.queryByText(/无法保存浏览会话/)).not.toBeInTheDocument();
});

test('合并保存尚未执行就退出时，仍保存最新搜索、标签和真实滚动位置', async () => {
  installMock([folder(), folder('B')]);
  const view = render(<App />); await ready();
  await enterSearch('.jpg'); await ready();
  scroll(1500); await switchTab(1);
  viewport().scrollTop = 2900;
  quit(view);
  const saved = JSON.parse(localStorage.getItem('pav.tabs.v1'));
  expect(saved.activeIndex).toBe(1);
  expect(saved.tabs[0].browsing.queries.some(([, query]) => query === '.jpg')).toBe(true);
  expect(saved.tabs[1].browsing.memories[0][2].grid.top).toBe(2900);
  render(<App />); await ready();
  await waitFor(() => expect(viewport().scrollTop).toBe(2900));
  await switchTab(0);
  expect(screen.getByRole('searchbox')).toHaveValue('.jpg');
  await waitFor(() => expect(viewport().scrollTop).toBe(1500));
});

test('一次存储失败保留旧存档，恢复写入后保存最新位置与搜索', async () => {
  installMock([folder(), folder('B')]);
  const view = render(<App />); await ready();
  scroll(1200); fireEvent(window, new Event('beforeunload'));
  const previous = localStorage.getItem('pav.tabs.v1');
  const writer = jest.spyOn(window.localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  await enterSearch('.jpg'); await ready();
  scroll(1800); fireEvent(window, new Event('beforeunload'));
  expect(localStorage.getItem('pav.tabs.v1')).toBe(previous);
  writer.mockRestore();
  fireEvent(window, new Event('pagehide'));
  const saved = JSON.parse(localStorage.getItem('pav.tabs.v1'));
  expect(saved.tabs[0].browsing.queries.some(([, query]) => query === '.jpg')).toBe(true);
  expect(saved.tabs[0].browsing.memories.find(([, query]) => query === '.jpg')[2].grid.top).toBe(1800);
  quit(view); render(<App />); await ready();
  expect(screen.getByRole('searchbox')).toHaveValue('.jpg');
  await waitFor(() => expect(viewport().scrollTop).toBe(1800));
});

test('最后返回套图的旧token不覆盖重启后滚动位置', async () => {
  installMock([{ kind: 'cos-sets', viewKind: 'all', returnSetId: 'set-0', returnToken: 'old' }]);
  const view = render(<App />); await ready(); scroll(1600); quit(view);
  render(<App />); await ready();
  await waitFor(() => expect(viewport().scrollTop).toBe(1600));
});

test('重启换窗口宽度按内容锚点定位，不依赖旧像素高度', async () => {
  installMock([folder()]); const view = render(<App />); await ready(); scroll(1600); quit(view);
  const browsing = JSON.parse(localStorage.getItem('pav.tabs.v1')).tabs[0].browsing;
  const anchor = browsing.memories.find(([, , m]) => m.grid)[2].grid.anchor;
  jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(650);
  render(<App />); await ready();
  await waitFor(() => expect(viewport().scrollTop).toBeGreaterThan(1600));
  expect([...viewport().querySelectorAll('[data-key]')].some(el => el.dataset.key === anchor)).toBe(true);
});

test('重启时锚点删除或列表变短仍回到有效内容', async () => {
  installMock([folder()]); const view = render(<App />); await ready(); scroll(7000); quit(view);
  removed = new Set(Array.from({ length: 100 }, (_, i) => i + 80));
  render(<App />); await ready();
  await waitFor(() => expect(viewport().scrollTop).toBeGreaterThan(0));
  expect(viewport().scrollTop).toBeLessThanOrEqual(viewport().scrollHeight - 500);
  expect(viewport().querySelectorAll('.grid-card').length).toBeGreaterThan(0);
});

test('来源暂不可用退出不覆盖保存锚点，下次可用时仍能恢复', async () => {
  const invoke = installMock([folder()]); const view = render(<App />); await ready(); scroll(1600); quit(view);
  const original = invoke.getMockImplementation();
  invoke.mockImplementation((channel, ...args) => channel === 'get-directory-level-v1' ? Promise.reject(new Error('暂不可用')) : original(channel, ...args));
  const failed = render(<App />); await screen.findByText('暂不可用'); quit(failed);
  invoke.mockImplementation(original); render(<App />); await ready();
  await waitFor(() => expect(viewport().scrollTop).toBe(1600));
});

test.each(['preferences', 'memories'])('旧标签会话 %s 中的来源编号恢复为入库时间降序', async slot => {
  const person = { kind: 'cos-sets', viewKind: 'cosers', entity: { id: 'person:a', name: 'A' } };
  const identity = { kind: 'cos-sets', viewKind: 'cosers', entityId: 'person:a' };
  const invoke = installMock([person]);
  // 标签页的旧选择应退回默认值，而不是继承另一个标签写入的排序。
  localStorage.setItem('pav.cos.sort.v1:sets:cosers:person:a', JSON.stringify({ field: 'imageCount', direction: 'desc' }));
  const legacy = { cosSort: { field: 'sourceOrder', direction: 'desc' }, cosSource: 's2' };
  const session = JSON.parse(localStorage.getItem('pav.tabs.v1'));
  session.tabs[0].browsing = { version: 1, [slot]: [slot === 'preferences' ? [identity, legacy] : [identity, '', legacy]] };
  localStorage.setItem('pav.tabs.v1', JSON.stringify(session));

  const view = render(<App />);
  await ready();
  expect(personSortSelect()).toHaveValue('intakeAt');
  expect(invoke.mock.calls.filter(([channel]) => channel === 'cos-list-sets')).toEqual([
    ['cos-list-sets', { sortBy: 'intakeAt', sortDirection: 'desc', coserId: 'person:a', offset: 0, limit: 60 }]
  ]);
  quit(view);
  expect(localStorage.getItem('pav.tabs.v1')).not.toMatch(/sourceOrder|cosSource/);
});

test('旧标签直接恢复套图时换套队列也使用入库时间降序', async () => {
  const invoke = installMock([{
    kind: 'cos-set', setId: 'set-0', name: '照片套图',
    options: { sortBy: 'sourceOrder', sortDirection: 'desc', coserId: 'person:a', sequenceId: 's2', orderRevision: 'old' }
  }]);
  render(<App />);
  await ready();
  expect(invoke.mock.calls.filter(([channel]) => channel === 'cos-list-set-ids')).toEqual([
    ['cos-list-set-ids', { sortBy: 'intakeAt', sortDirection: 'desc', coserId: 'person:a' }]
  ]);
});

test('正在加载下一页时退出仍捕获已有内容的最后实际位置', async () => {
  const invoke = installMock([{ kind: 'cos-sets', viewKind: 'all' }]);
  const original = invoke.getMockImplementation(); let block = true;
  invoke.mockImplementation((channel, ...args) => channel === 'cos-list-sets' && args[0].offset > 0 && block ? new Promise(() => {}) : original(channel, ...args));
  const view = render(<App />); await ready();
  scroll(viewport().scrollHeight - 500); await act(async () => {});
  viewport().scrollTop = 1200; quit(view); block = false;
  render(<App />); await ready();
  await waitFor(() => expect(viewport().scrollTop).toBe(1200));
});

test('署名页的喜欢筛选与对应滚动位置一起重启恢复', async () => {
  const invoke = installMock([{ kind: 'cos-cosers' }]); const original = invoke.getMockImplementation();
  const people = sets.map(set => ({ id: `person:${set.id}`, name: set.displayName, setCount: 2, liked: true }));
  invoke.mockImplementation((channel, ...args) => channel === 'cos-list-cosers' ? Promise.resolve({ items: people.slice(args[0].offset, args[0].offset + args[0].limit), total: people.length, likedCount: 180 }) : original(channel, ...args));
  const view = render(<App />); await ready();
  fireEvent.click(screen.getByRole('button', { name: '已置顶 180' })); await ready(); scroll(1600); quit(view);
  render(<App />); await ready();
  expect(screen.getByRole('button', { name: '已置顶 180' })).toHaveAttribute('aria-pressed', 'true');
  await waitFor(() => expect(viewport().scrollTop).toBe(1600));
});

test('收藏采用全局初始列表视图，分类和各自滚动随标签恢复，手动视图偏好重启保留', async () => {
  const invoke = installMock([{ kind: 'favorites' }, folder()]);
  localStorage.setItem('photoViewerSettings', JSON.stringify({ defaultViewMode: 'list' }));
  const original = invoke.getMockImplementation();
  const entries = Array.from({ length: 100 }, (_, i) => ({ id: String(i), name: `收藏 ${i}`, path: `/test/${i}.jpg` }));
  invoke.mockImplementation((channel, ...args) => channel === 'load-favorites'
    ? Promise.resolve({ folders: entries, albums: [], images: entries }) : original(channel, ...args));
  jest.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function () {
    return Number.parseFloat(this.querySelector('.fav-list-body, .folder-scroll-inner')?.style.height) || 500;
  });
  let view = render(<App />);
  const list = () => screen.findByLabelText('收藏列表');
  fireEvent.scroll(await list(), { target: { scrollTop: 680 } });
  fireEvent.click(screen.getByRole('button', { name: '单张图片 100' }));
  expect((await list()).scrollTop).toBe(0);
  fireEvent.scroll(await list(), { target: { scrollTop: 1020 } });
  await switchTab(1, '文件列表');
  await switchTab(0, '收藏列表');
  expect(screen.getByRole('button', { name: '单张图片 100' })).toHaveAttribute('aria-pressed', 'true');
  expect((await list()).scrollTop).toBe(1020);
  fireEvent.click(screen.getByRole('button', { name: '相册与套图 100' }));
  expect((await list()).scrollTop).toBe(680);
  fireEvent.click(screen.getByRole('button', { name: '图标视图' }));
  await ready();
  quit(view);
  view = render(<App />);
  await ready();
  expect(screen.queryByLabelText('收藏列表')).not.toBeInTheDocument();
});

test('手动标签组保留活跃标签、搜索词和滚动位置', async () => {
  installMock([folder(), folder('B')]);
  render(<App />);
  await ready();
  await switchTab(1);
  await enterSearch('.jpg');
  await ready();
  scroll(1500);
  fireEvent.contextMenu(screen.getAllByRole('tab')[1]);
  fireEvent.click(screen.getByRole('menuitem', { name: '保存当前标签组' }));
  expect(screen.getByText('已保存当前标签组')).toBeVisible();
  await switchTab(0);
  fireEvent.contextMenu(screen.getAllByRole('tab')[0]);
  fireEvent.click(screen.getByRole('menuitem', { name: '恢复已保存标签组' }));
  await ready();
  expect(screen.getAllByRole('tab')[1]).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('searchbox')).toHaveValue('.jpg');
  expect(viewport().scrollTop).toBe(1500);
});

test('同标签搜索词变化不重置已经选定的 Cos 排序', async () => {
  const location = { kind: 'cos-sets', viewKind: 'cosers', entity: { id: 'person:a', name: 'A' } };
  installMock([location]);
  render(<App />);
  await ready();
  expect(personSortSelect()).toHaveValue('intakeAt');
  await enterSearch('套图');
  await ready();
  fireEvent.change(personSortSelect(), { target: { value: 'imageCount' } });
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
  await ready();
  expect(personSortSelect()).toHaveValue('imageCount');
});

test('没有结果的连续搜索不生成空滚动记录，截断历史清除孤儿记录', async () => {
  installMock([folder()]);
  localStorage.setItem('pav.tabs.v1', JSON.stringify({ tabs: [{
    history: [folder(), folder('abandoned')], historyIndex: 0,
    browsing: { version: 1, queries: [[folder('abandoned'), 'orphan']],
      memories: [[folder('abandoned'), 'orphan', { grid: { anchor: 'old', top: 1, index: 0, offset: 1, count: 1 } }]] }
  }] }));
  render(<App />);
  await ready();
  for (let i = 0; i < 12; i++) {
    await enterSearch(`no-results-${i}`);
    await screen.findByText(/没有找到/);
  }
  fireEvent.mouseEnter(screen.getByLabelText('侧栏'));
  openSidebarLibrary();
  fireEvent.click(screen.getByRole('button', { name: '我的收藏' }));
  fireEvent(window, new Event('beforeunload'));
  const { browsing } = JSON.parse(localStorage.getItem('pav.tabs.v1')).tabs[0];
  expect(browsing.memories.every(([identity, query]) => !identity.relativePath && !query)).toBe(true);
  expect(browsing.queries.map(([, query]) => query)).toEqual(['no-results-11']);
});

test('在新标签打开套图后，返回携带搜索、排序和滚动，不切回原标签', async () => {
  const invoke = installMock([{ kind: 'cos-sets', viewKind: 'all' }]);
  render(<App />);
  await ready();
  await enterSearch('作品条件');
  fireEvent.change(screen.getByRole('combobox', { name: '排序' }), { target: { value: 'mediaDate' } });
  await ready();
  scroll(1500);
  const card = viewport().querySelector('.grid-card');
  fireEvent.contextMenu(card);
  fireEvent.click(screen.getByRole('menuitem', { name: '在新标签页打开' }));
  await screen.findByRole('button', { name: '下一套' });
  expect(screen.getAllByRole('tab')).toHaveLength(2);
  fireEvent.keyDown(window, { key: 'ArrowUp', metaKey: true });
  await ready();
  expect(screen.getAllByRole('tab')[1]).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('searchbox')).toHaveValue('作品条件');
  expect(screen.getByRole('combobox', { name: '排序' })).toHaveValue('mediaDate');
  await waitFor(() => expect(viewport().scrollTop).toBe(1500));
  expect(invoke).toHaveBeenCalledWith('cos-list-sets', expect.objectContaining({ query: '作品条件', sortBy: 'mediaDate' }));
  await switchTab(0);
  await waitFor(() => expect(viewport().scrollTop).toBe(1500));
});

test('搜索换条件不重复请求图库状态', async () => {
  const invoke = installMock([{ kind: 'cos-sets', viewKind: 'all' }]);
  render(<App />);
  await ready();
  await enterSearch('甲');
  await ready();
  await enterSearch('乙');
  await ready();
  expect(invoke.mock.calls.filter(([channel]) => channel === 'cos-get-status')).toHaveLength(1);
});

test('组字不查询，提交后短防抖，换词不重挂页头且拒绝旧请求', async () => {
  const invoke = installMock([{ kind: 'cos-sets', viewKind: 'all' }]);
  const original = invoke.getMockImplementation();
  let finishOld;
  invoke.mockImplementation((channel, options, ...rest) => {
    if (channel === 'cos-list-sets' && options.query === '流萤') {
      return new Promise(resolve => { finishOld = resolve; });
    }
    if (channel === 'cos-list-sets' && options.query === '飞鸟马时') {
      return Promise.resolve({ items: [{ ...sets[0], displayName: '新查询的结果' }], total: 1 });
    }
    return original(channel, options, ...rest);
  });
  render(<App />);
  await ready();
  const sort = screen.getByRole('combobox', { name: '排序' });
  fireEvent.keyDown(window, { key: 'f', metaKey: true });
  const search = screen.getByRole('searchbox');
  await waitFor(() => expect(search).toHaveFocus());

  fireEvent.compositionStart(search);
  fireEvent.change(search, { target: { value: 'liu ying' } });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 220)); });
  expect(invoke.mock.calls.filter(([channel]) => channel === 'cos-list-sets' )).toHaveLength(1);

  fireEvent.compositionEnd(search, { data: '流萤', target: { value: '流萤' } });
  expect(finishOld).toBeUndefined();
  await waitFor(() => expect(finishOld).toBeDefined());
  fireEvent.change(search, { target: { value: '飞' } });
  fireEvent.change(search, { target: { value: '飞鸟马时' } });
  await screen.findByText('新查询的结果');
  await act(async () => finishOld({ items: [{ ...sets[1], displayName: '过期查询的结果' }], total: 1 }));
  expect(screen.queryByText('过期查询的结果')).not.toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: '排序' })).toBe(sort);
  expect(invoke.mock.calls.some(([channel, options]) => channel === 'cos-list-sets' && options.query === '飞')).toBe(false);

  fireEvent.keyDown(search, { key: 'Escape' });
  expect(search).not.toHaveFocus();
  expect(search).toHaveValue('飞鸟马时');
  expect(screen.getByText('新查询的结果')).toBeVisible();
  search.focus();
  fireEvent.change(search, { target: { value: '尚未提交' } });
  fireEvent.keyDown(search, { key: 'Escape' });
  expect(search).toHaveValue('飞鸟马时');
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 170)); });
  expect(invoke.mock.calls.some(([channel, options]) => channel === 'cos-list-sets' && options.query === '尚未提交')).toBe(false);
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(search).toHaveValue('');
  expect(screen.getByRole('button', { name: '后退' })).toBeDisabled();
});

test.each([
  [{ kind: 'cos-sets', viewKind: 'all', recentOnly: true }, '最近添加'],
  [{ kind: 'cos-cosers' }, '署名'],
  [{ kind: 'cos-characters' }, '角色']
])('%s 明示扩大范围并携带原查询', async (location, scope) => {
  const invoke = installMock([location]);
  const original = invoke.getMockImplementation();
  invoke.mockImplementation((channel, options, ...rest) => {
    if (channel === 'cos-list-sets' && options.viewKind === 'recent'
      || ['cos-list-characters', 'cos-list-cosers'].includes(channel)) {
      return Promise.resolve({ items: [], total: 0 });
    }
    return original(channel, options, ...rest);
  });
  render(<App />);
  const search = screen.getByRole('searchbox', { name: new RegExp(scope) });
  fireEvent.change(search, { target: { value: 'Ｇ４４ 飞鸟马时' } });
  fireEvent.click(await screen.findByRole('button', { name: '在全部作品中搜索' }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('cos-list-sets',
    expect.objectContaining({ query: 'Ｇ４４ 飞鸟马时' })));
  expect(screen.getByRole('searchbox', { name: /全部作品/ })).toHaveValue('Ｇ４４ 飞鸟马时');
  fireEvent.keyDown(window, { key: '[', metaKey: true });
  expect(screen.getByRole('searchbox', { name: new RegExp(scope) })).toHaveValue('Ｇ４４ 飞鸟马时');
});

test.each([true, false])('深滚动筛选后换套并重启，返回时原卡存在=%s', async originalSurvives => {
  const invoke = installMock([{ kind: 'cos-sets', viewKind: 'all', recentOnly: true }]);
  const original = invoke.getMockImplementation();
  let results = [...sets];
  let revision = 1;
  invoke.mockImplementation(async (channel, options, ...rest) => {
    if (channel === 'cos-list-sets') return {
      items: results.slice(options.offset, options.offset + options.limit),
      total: results.length,
      snapshotRevision: revision,
      anchorIndex: results.findIndex(set => set.id === options.anchorId)
    };
    if (channel === 'cos-list-set-ids') return results.map(set => set.id);
    if (channel === 'cos-list-random-set-ids') return [sets[19].id];
    if (channel === 'cos-get-set') return sets.find(set => set.id === options);
    return original(channel, options, ...rest);
  });
  const view = render(<App />);
  await ready();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Ｇ４４ 飞鸟马时' } });
  const condition = { query: 'Ｇ４４ 飞鸟马时', viewKind: 'recent', sortBy: 'firstIntakeAt' };
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('cos-list-sets', expect.objectContaining(condition)));
  await ready();
  scroll(3000);
  const card = await waitFor(() => {
    const row = [...viewport().querySelectorAll('.vg-row')].find(node => parseFloat(node.style.top) >= 3000);
    expect(row?.firstElementChild).toBeInTheDocument();
    return row.firstElementChild;
  });
  const cardOffset = parseFloat(card.parentElement.style.top) - viewport().scrollTop;
  const originalId = card.dataset.key;
  const originalIndex = sets.findIndex(set => set.id === originalId);
  fireEvent.click(card);
  await screen.findByText('0.jpg');
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('cos-list-set-ids', expect.objectContaining(condition)));
  fireEvent.keyDown(window, { key: 'd' });
  await waitFor(() => expect(screen.getByRole('tab')).toHaveTextContent(sets[originalIndex + 1].displayName));
  fireEvent.keyDown(window, { key: 'a' });
  await waitFor(() => expect(screen.getByRole('tab')).toHaveTextContent(sets[originalIndex].displayName));
  fireEvent.click(screen.getByRole('button', { name: '随机一套' }));
  await waitFor(() => expect(screen.getByRole('tab')).toHaveTextContent(sets[19].displayName));
  expect(invoke).toHaveBeenCalledWith('cos-list-random-set-ids', expect.objectContaining(condition));

  results.splice(originalIndex, 1);
  if (originalSurvives) results.splice(145, 0, sets[originalIndex]);
  revision += 1;
  quit(view);
  render(<App />);
  await screen.findByText('0.jpg');
  fireEvent.keyDown(window, { key: 'Escape' });
  await ready();
  expect(screen.getByRole('searchbox')).toHaveValue(condition.query);
  expect(screen.getByRole('button', { name: '最近添加' })).toHaveAttribute('aria-pressed', 'true');
  expect(invoke).toHaveBeenCalledWith('cos-list-sets', expect.objectContaining({ ...condition, anchorId: originalId }));
  if (originalSurvives) {
    await waitFor(() => expect(viewport().querySelector(`[data-key="${originalId}"]`)).toBeInTheDocument());
    const restored = viewport().querySelector(`[data-key="${originalId}"]`);
    expect(parseFloat(restored.parentElement.style.top) - viewport().scrollTop).toBeCloseTo(cardOffset);
    expect(viewport().scrollTop).toBeGreaterThan(3000);
  } else {
    expect(viewport().scrollTop).toBe(3000);
  }
});

test('搜索署名打开实体后从空查询开始，向上回到原署名词和置顶条件', async () => {
  const invoke = installMock([{ kind: 'cos-cosers' }]);
  const original = invoke.getMockImplementation();
  invoke.mockImplementation(async (channel, options, ...rest) => {
    if (channel === 'cos-list-cosers') {
      return { items: [{ id: 'person:g44', name: 'G44', setCount: 1, liked: true }], total: 1, likedCount: 1 };
    }
    return original(channel, options, ...rest);
  });
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: '已置顶 1' }));
  await enterSearch('Ｇ４４');
  fireEvent.click(await screen.findByText('G44'));
  expect(screen.getByRole('searchbox', { name: /此处的作品/ })).toHaveValue('');
  await enterSearch('飞鸟马时');
  expect(invoke).toHaveBeenCalledWith('cos-list-sets',
    expect.objectContaining({ query: '飞鸟马时', coserId: 'person:g44' }));
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(screen.getByRole('searchbox', { name: /署名/ })).toHaveValue('Ｇ４４');
  expect(screen.getByRole('button', { name: /^已置顶/ })).toHaveAttribute('aria-pressed', 'true');
  expect(invoke.mock.calls.filter(([channel]) => channel === 'cos-list-cosers').at(-1)[1])
    .toMatchObject({ query: 'Ｇ４４', likedOnly: true });
});

test('套内搜索点开半可见的照片，关闭仍保留该照片与原滚动像素', async () => {
  installMock([{ kind: 'cos-set', setId: 'photo-set', name: '照片套图' }]);
  render(<App />);
  await ready();
  await enterSearch('.jpg');
  await ready();
  scroll(1500);
  const card = await waitFor(() => {
    const rows = [...viewport().querySelectorAll('.vg-row')];
    const nextRow = rows.findIndex(node => parseFloat(node.style.top) > 1500);
    expect(nextRow).toBeGreaterThan(0);
    // The prior row is still visible: the bottom gap has not scrolled into view.
    expect(parseFloat(rows[nextRow].style.top) - 1500).toBeGreaterThan(16);
    return rows[nextRow - 1].firstElementChild;
  });
  const key = card.dataset.key;
  fireEvent.click(card);
  await screen.findByRole('dialog', { name: '大图查看器' });
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(viewport().querySelector(`[data-key="${key}"]`)).toHaveClass('selected');
  expect(viewport().scrollTop).toBe(1500);
});

test('⌘[ 返回打开前的搜索结果时按卡片定位，⌘] 仍回原套图历史项', async () => {
  const invoke = installMock([{ kind: 'cos-sets', viewKind: 'all' }]);
  const original = invoke.getMockImplementation();
  let results = [...sets];
  invoke.mockImplementation(async (channel, options, ...rest) => {
    if (channel === 'cos-list-sets') return {
      items: results.slice(options.offset, options.offset + options.limit),
      total: results.length,
      anchorIndex: results.findIndex(set => set.id === options.anchorId)
    };
    return original(channel, options, ...rest);
  });
  render(<App />);
  await ready();
  await enterSearch('作品');
  fireEvent.click(await screen.findByText(sets[0].displayName));
  await screen.findByText('0.jpg');
  results = [...sets.slice(1), sets[0]];
  fireEvent.keyDown(window, { key: '[', metaKey: true });
  await ready();
  expect(invoke).toHaveBeenCalledWith('cos-list-sets', expect.objectContaining({ query: '作品', anchorId: 'set-0' }));
  expect(screen.getByRole('searchbox')).toHaveValue('作品');
  fireEvent.keyDown(window, { key: ']', metaKey: true });
  await screen.findByText('0.jpg');
  expect(screen.getByRole('tab')).toHaveTextContent(sets[0].displayName);
});

test('changing split direction keeps each grid near its previous top photo', async () => {
  installMock([folder('north'), folder('south')]);
  const callbacks = new Map();
  const OriginalResizeObserver = window.ResizeObserver;
  window.ResizeObserver = class {
    constructor(callback) { this.callback = callback; }
    observe(element) { callbacks.set(element, this.callback); }
    disconnect() {}
  };
  const width = jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(420);
  try {
    const { container } = render(<App />);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: '开启分屏' }));
    await waitFor(() => expect(screen.getAllByLabelText('文件网格')).toHaveLength(2));
    const area = container.querySelector('.browse-panes');
    const grids = screen.getAllByLabelText('文件网格');
    const resize = (element, dimensions) => callbacks.get(element)([{ target: element, contentRect: dimensions }]);
    act(() => resize(area, { width: 900, height: 500 }));
    fireEvent.scroll(grids[0], { target: { scrollTop: 1600 } });
    fireEvent.scroll(grids[1], { target: { scrollTop: 4200 } });
    function topPhoto(grid) {
      const renderedRows = [...grid.querySelectorAll('.vg-row')];
      const top = renderedRows.find(row => Number.parseFloat(row.style.top) <= grid.scrollTop
        && row.nextElementSibling && Number.parseFloat(row.nextElementSibling.style.top) > grid.scrollTop);
      return top?.firstChild.dataset.key;
    }
    await waitFor(() => expect(grids.map(topPhoto).every(Boolean)).toBe(true));
    const anchors = grids.map(topPhoto);
    width.mockReturnValue(810);
    await act(async () => {
      resize(area, { width: 900, height: 1600 });
      grids.forEach(element => resize(element, { width: 810, height: 500 }));
    });
    grids.forEach((grid, index) => {
      const anchorRow = [...grid.querySelectorAll('.vg-row')].find(row => [...row.children].some(card => card.dataset.key === anchors[index]));
      expect(anchorRow).toBeDefined();
      const offset = grid.scrollTop - Number.parseFloat(anchorRow.style.top);
      const rowHeight = Number.parseFloat(anchorRow.nextElementSibling.style.top) - Number.parseFloat(anchorRow.style.top);
      expect(offset).toBeGreaterThanOrEqual(0);
      expect(offset).toBeLessThan(rowHeight);
    });
  } finally {
    window.ResizeObserver = OriginalResizeObserver;
  }
});
