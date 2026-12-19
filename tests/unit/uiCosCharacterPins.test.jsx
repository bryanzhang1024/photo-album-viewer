import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import CosEntityPage from '../../src/ui/features/cos/CosEntityPage';
import CosSetListPage from '../../src/ui/features/cos/CosSetListPage';
import { CHANNELS } from '../../src/ui/data/ipc';
import { PagePreferencesContext, ScrollMemoryContext } from '../../src/ui/hooks/useScrollMemory';

const miku = { id: 'character:初音未来', name: '初音未来', setCount: 2 };
const rin = { id: 'character:镜音铃', name: '镜音铃', setCount: 1 };
const pinState = (revision, pinnedIds = [], extra = {}) => ({ revision, pinnedIds, loaded: true, error: null, ...extra });
const filter = () => within(screen.getByLabelText('角色筛选'));
const star = (entity, label) => within(screen.getByText(entity.name).closest('article')).getByRole('button', { name: label });
const characterSortKey = 'pav.cos.sort.v1:entities:characters';

beforeEach(() => window.localStorage.clear());
afterEach(() => jest.restoreAllMocks());

function installApi({ initial = pinState(1), overrides = {} } = {}) {
  const listeners = new Map();
  let state = initial;
  const emit = (channel, payload) => listeners.get(channel)?.forEach(listener => listener(payload));
  const invoke = jest.fn(async (channel, ...args) => {
    if (overrides[channel]) return overrides[channel](...args);
    if (channel === CHANNELS.COS_GET_STATUS) return {
      roots: [{ id: 'root', status: 'online' }], state: 'ready', summary: { setCount: 1 }
    };
    if (channel === CHANNELS.COS_GET_CHARACTER_PIN_STATE) return state;
    if (channel === CHANNELS.COS_SET_CHARACTER_PINNED) {
      const [id, pinned] = args;
      const ids = state.pinnedIds.filter(value => value !== id);
      if (pinned) ids.push(id);
      state = pinState(state.revision + 1, ids);
      emit(CHANNELS.COS_CHARACTER_PIN_STATE_UPDATED, state);
      return state;
    }
    if (channel === CHANNELS.COS_LIST_CHARACTERS) {
      const [{ pinnedOnly, query, sortBy, sortDirection }] = args;
      const items = [miku, rin].map(entity => ({ ...entity, pinned: state.pinnedIds.includes(entity.id) }))
        .filter(entity => (!pinnedOnly || entity.pinned) && (!query || entity.name.includes(query)))
        .sort((a, b) => Number(b.pinned) - Number(a.pinned)
          || (sortBy === 'setCount' ? (a.setCount - b.setCount) * (sortDirection === 'asc' ? 1 : -1) : 0));
      return { items, total: items.length, snapshotRevision: `1:${state.revision}`, pinnedCount: state.pinnedIds.length };
    }
    if (channel === CHANNELS.COS_LIST_COSERS) return { items: [], total: 0, likedCount: 0 };
    if (channel === CHANNELS.COS_LIST_SETS) return { items: [{ id: 'set-one', displayName: '兔子洞套图' }], total: 1 };
    return null;
  });
  window.electronAPI = {
    platform: 'darwin', invoke,
    on(channel, listener) {
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel).add(listener);
      return () => listeners.get(channel).delete(listener);
    }
  };
  return {
    invoke, emit,
    update(next) {
      state = next;
      emit(CHANNELS.COS_CHARACTER_PIN_STATE_UPDATED, state);
    }
  };
}

test('卡片星标与右键菜单只切换置顶，「全部」和「已置顶」按角色过滤', async () => {
  const { invoke } = installApi();
  const openEntity = jest.fn();
  render(<CosEntityPage kind="characters" onOpenEntity={openEntity} />);
  await screen.findByText(rin.name);
  expect(filter().getByRole('button', { name: '全部' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(star(rin, '置顶角色'));
  await waitFor(() => expect(filter().getByRole('button', { name: '已置顶 1' })).toBeVisible());
  expect(screen.getAllByRole('article')[0]).toHaveTextContent(rin.name);
  fireEvent.click(filter().getByRole('button', { name: '已置顶 1' }));
  await waitFor(() => expect(screen.queryByText(miku.name)).not.toBeInTheDocument());
  fireEvent.contextMenu(await screen.findByText(rin.name));
  fireEvent.click(screen.getByRole('menuitem', { name: '取消置顶' }));
  expect(await screen.findByText('还没有置顶角色')).toBeVisible();
  expect(openEntity).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenCalledWith(CHANNELS.COS_SET_CHARACTER_PINNED, rin.id, true);
  expect(invoke).toHaveBeenCalledWith(CHANNELS.COS_SET_CHARACTER_PINNED, rin.id, false);
  fireEvent.click(screen.getByRole('button', { name: '查看全部角色' }));
  fireEvent.contextMenu(await screen.findByText(miku.name));
  expect(screen.getByRole('menuitem', { name: '置顶角色' })).toBeVisible();
});

test('置顶内搜索无结果时保词切回全部；保留页头的全部作品搜索', async () => {
  const { invoke } = installApi({ initial: pinState(1, [rin.id]) });
  const openEntity = jest.fn();
  const allWorks = jest.fn();
  const preferences = { characterPinnedOnly: true, onChange: jest.fn() };
  render(<PagePreferencesContext.Provider value={preferences}>
    <CosEntityPage kind="characters" searchQuery="初音" onOpenEntity={openEntity} onSearchAllWorks={allWorks} />
  </PagePreferencesContext.Provider>);
  expect(await screen.findByText('已置顶角色中没有找到「初音」')).toBeVisible();
  expect(screen.getByRole('button', { name: '在全部作品中搜索' })).toBeVisible();
  preferences.onChange.mockClear();
  fireEvent.click(screen.getByRole('button', { name: '在全部角色中搜索' }));
  expect(await screen.findByText(miku.name)).toBeVisible();
  expect(screen.queryByRole('button', { name: '在全部角色中搜索' })).not.toBeInTheDocument();
  expect(invoke).toHaveBeenLastCalledWith(CHANNELS.COS_LIST_CHARACTERS, expect.objectContaining({ query: '初音', pinnedOnly: false }));
  expect(preferences.characterPinnedOnly).toBe(false);
  expect(preferences.onChange).toHaveBeenCalledTimes(1);
  expect(openEntity).not.toHaveBeenCalled();
  expect(allWorks).not.toHaveBeenCalled();
});

test('首次读坏不报已置顶 0，可查看全部或只重试置顶文件', async () => {
  const broken = pinState(1, [], { loaded: false, error: '原文件已保留' });
  let update;
  const read = jest.fn(options => {
    if (!options?.reload) return broken;
    const restored = pinState(2);
    update(restored);
    return restored;
  });
  const api = installApi({ initial: broken, overrides: { [CHANNELS.COS_GET_CHARACTER_PIN_STATE]: read } });
  update = api.update;
  const preferences = { characterPinnedOnly: true, onChange: jest.fn() };
  render(<PagePreferencesContext.Provider value={preferences}><CosEntityPage kind="characters" /></PagePreferencesContext.Provider>);
  expect(await screen.findByText('无法读取角色置顶')).toBeVisible();
  expect(filter().getByRole('button', { name: '已置顶', exact: true })).toBeVisible();
  expect(filter().queryByRole('button', { name: '已置顶 0' })).not.toBeInTheDocument();
  expect(screen.queryByText('人物资料异常')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '查看全部角色' }));
  expect(await screen.findByText(miku.name)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '角色置顶文件损坏' }));
  expect(screen.getByText('查看技术详情')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '立即重试' }));
  await waitFor(() => expect(filter().getByRole('button', { name: '已置顶 0' })).toBeVisible());
  expect(screen.queryByRole('button', { name: '角色置顶文件损坏' })).not.toBeInTheDocument();
  expect(read).toHaveBeenLastCalledWith({ reload: true });
  expect(api.invoke.mock.calls.some(([channel]) => channel === CHANNELS.COS_REFRESH)).toBe(false);
});

test('角色列表 IPC 读失败不显示搜索空结果，即使图库还在索引', async () => {
  installApi({ overrides: {
    [CHANNELS.COS_GET_STATUS]: () => ({ roots: [], state: 'indexing', refreshing: true }),
    [CHANNELS.COS_LIST_CHARACTERS]: () => { throw new Error('列表读取失败'); }
  } });
  render(<CosEntityPage kind="characters" searchQuery="初音" />);
  expect(await screen.findByRole('alert')).toHaveTextContent('暂时无法读取图库');
  expect(screen.queryByText(/没有找到/)).not.toBeInTheDocument();
});

test('角色套图页从实时状态读取星标，置顶和跨窗口变更都不重载套图', async () => {
  const { invoke, update } = installApi();
  render(<CosSetListPage viewKind="characters" entity={{ ...miku, pinned: true }} />);
  await screen.findByText('兔子洞套图');
  const requests = () => invoke.mock.calls.filter(([channel]) => channel === CHANNELS.COS_LIST_SETS);
  expect(requests()[0][1]).toMatchObject({ sortBy: 'name', characterId: miku.id });
  fireEvent.click(screen.getByRole('button', { name: '置顶角色' }));
  expect(await screen.findByRole('button', { name: '已置顶' })).toHaveAttribute('aria-pressed', 'true');
  act(() => update(pinState(3)));
  expect(screen.getByRole('button', { name: '置顶角色' })).toHaveAttribute('aria-pressed', 'false');
  expect(requests()).toHaveLength(1);
});

test('跨窗口事件重载角色列表，旧回包和旧事件均不能回退星标', async () => {
  let finishRead;
  const delayed = new Promise(resolve => { finishRead = resolve; });
  const { invoke, emit, update } = installApi({ overrides: {
    [CHANNELS.COS_GET_CHARACTER_PIN_STATE]: () => delayed
  } });
  render(<CosEntityPage kind="characters" />);
  await screen.findByText(rin.name);
  act(() => update(pinState(3, [rin.id])));
  await waitFor(() => expect(screen.getAllByRole('article')[0]).toHaveTextContent(rin.name));
  await act(async () => {
    finishRead(pinState(1));
    emit(CHANNELS.COS_CHARACTER_PIN_STATE_UPDATED, pinState(2));
  });
  expect(star(rin, '已置顶')).toHaveAttribute('aria-pressed', 'true');
  expect(invoke.mock.calls.filter(([channel]) => channel === CHANNELS.COS_LIST_CHARACTERS).length).toBeGreaterThan(1);
});

test('新标签默认全部，旧 people:false 滚动记忆照用，置顶拥有独立范围', async () => {
  const { invoke } = installApi({ initial: pinState(1, [rin.id]) });
  const grid = { anchor: miku.id, count: 75, top: 0, index: 0, offset: 0 };
  const memory = { variants: { 'people:false': { grid } } };
  const session = { characterPinnedOnly: true, onChange: jest.fn() };
  const tab = (id, preferences) => (
    <PagePreferencesContext.Provider key={id} value={preferences}>
      <ScrollMemoryContext.Provider value={memory}><CosEntityPage kind="characters" /></ScrollMemoryContext.Provider>
    </PagePreferencesContext.Provider>
  );
  const view = render(tab('new', { onChange: jest.fn() }));
  await screen.findByText(miku.name);
  expect(filter().getByRole('button', { name: '全部' })).toHaveAttribute('aria-pressed', 'true');
  expect(invoke).toHaveBeenCalledWith(CHANNELS.COS_LIST_CHARACTERS, expect.objectContaining({ pinnedOnly: false, limit: 75 }));
  view.rerender(tab('restored', session));
  await screen.findByText(rin.name);
  expect(filter().getByRole('button', { name: '已置顶 1' })).toHaveAttribute('aria-pressed', 'true');
  expect(invoke).toHaveBeenCalledWith(CHANNELS.COS_LIST_CHARACTERS, expect.objectContaining({ pinnedOnly: true, limit: 60 }));
  expect(memory.variants['people:false'].grid).toEqual(grid);
});

test('角色排序默认名称升序，套数默认降序且可切换，偏好不影响署名页', async () => {
  const { invoke } = installApi({ initial: pinState(1, [rin.id]) });
  const preferences = { onChange: jest.fn() };
  const view = render(<PagePreferencesContext.Provider value={preferences}>
    <CosEntityPage kind="characters" />
  </PagePreferencesContext.Provider>);
  await screen.findByText(miku.name);
  const sort = screen.getByRole('combobox', { name: '排序' });
  expect(within(sort).getAllByRole('option').map(option => option.textContent)).toEqual(['名称', '套数']);
  expect(sort).toHaveValue('name');
  expect(screen.getByRole('button', { name: '升序，点击改为降序' })).toBeVisible();
  const expectSort = async (sortBy, sortDirection) => {
    await screen.findByText(miku.name);
    const requests = invoke.mock.calls.filter(([channel]) => channel === CHANNELS.COS_LIST_CHARACTERS);
    expect(requests.at(-1)[1]).toMatchObject({ sortBy, sortDirection });
    expect(screen.getAllByRole('article')[0]).toHaveTextContent(rin.name);
  };
  await expectSort('name', 'asc');

  const capture = jest.fn(() => preferences.cosSort);
  window.addEventListener('pav:capture-scroll', capture, { once: true });
  fireEvent.change(sort, { target: { value: 'setCount' } });
  expect(capture).toHaveReturnedWith({ field: 'name', direction: 'asc' });
  await expectSort('setCount', 'desc');
  fireEvent.click(screen.getByRole('button', { name: '降序，点击改为升序' }));
  await expectSort('setCount', 'asc');
  expect(preferences.cosSort).toEqual({ field: 'setCount', direction: 'asc' });
  const savedSort = window.localStorage.getItem(characterSortKey);
  expect(JSON.parse(savedSort)).toEqual(preferences.cosSort);
  view.unmount();

  const restored = render(<CosEntityPage kind="characters" />);
  await expectSort('setCount', 'asc');
  expect(screen.getByRole('combobox', { name: '排序' })).toHaveValue('setCount');
  restored.unmount();

  const coserPreferences = { likedOnly: true, onChange: jest.fn() };
  const read = jest.spyOn(Storage.prototype, 'getItem');
  const write = jest.spyOn(Storage.prototype, 'setItem');
  render(<PagePreferencesContext.Provider value={coserPreferences}>
    <CosEntityPage kind="cosers" />
  </PagePreferencesContext.Provider>);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith(CHANNELS.COS_LIST_COSERS,
    expect.objectContaining({ sortBy: 'name', likedOnly: true })));
  const [, coserOptions] = invoke.mock.calls.find(([channel]) => channel === CHANNELS.COS_LIST_COSERS);
  expect(coserOptions).not.toHaveProperty('sortDirection');
  expect(screen.queryByRole('combobox', { name: '排序' })).not.toBeInTheDocument();
  expect(coserPreferences).not.toHaveProperty('cosSort');
  expect(coserPreferences.onChange).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalledWith(characterSortKey);
  expect(write).not.toHaveBeenCalled();
  expect(window.localStorage.getItem(characterSortKey)).toBe(savedSort);
});

test.each([
  [false, '置顶角色', '未能置顶角色，请重试。'],
  [true, '已置顶', '未能取消置顶，请重试。']
])('角色页头显示就近写入失败，不改变星标或重载套图（初始置顶：%s）', async (pinned, label, failure) => {
  const { invoke } = installApi({
    initial: pinState(1, pinned ? [miku.id] : []),
    overrides: { [CHANNELS.COS_SET_CHARACTER_PINNED]: () => { throw new Error('磁盘不可写'); } }
  });
  render(<CosSetListPage viewKind="characters" entity={miku} />);
  await screen.findByText('兔子洞套图');
  fireEvent.click(screen.getByRole('button', { name: label }));
  expect(await screen.findByText(failure)).toBeVisible();
  expect(screen.getByRole('button', { name: label })).toHaveAttribute('aria-pressed', String(pinned));
  expect(invoke.mock.calls.filter(([channel]) => channel === CHANNELS.COS_LIST_SETS)).toHaveLength(1);
});
