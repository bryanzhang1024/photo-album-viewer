import React from 'react';
import { act, render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import App from '../../src/ui/App';

const SOURCE_A = { sourceId: 'src_a', label: 'A-库', rootPath: '/A' };
const NEW_SOURCE = { sourceId: 'src_new', label: 'new-root', rootPath: '/tmp/new-root' };

const SNAPSHOT = {
  locator: { sourceId: 'src_a', relativePath: '', absolutePath: '/A' },
  facts: { childDirectoryCount: 2, directMediaCount: 0 },
  children: [],
  directMedia: [],
  approximate: { coverSamples: [] }
};

function installElectronMock({ sources = [SOURCE_A], selected = '/tmp/new-root' } = {}) {
  const calls = [];
  const invoke = jest.fn(async (channel, payload) => {
    calls.push([channel, payload]);
    if (channel === 'load-source-roots-v1') return { ok: true, data: { sources } };
    if (channel === 'get-directory-level-v1') return { ok: true, data: SNAPSHOT };
    if (channel === 'select-directory') return selected;
    if (channel === 'save-source-root-v1') return { ok: true, data: { source: NEW_SOURCE } };
    if (channel === 'remove-source-root-v1') return { ok: true, data: { source: SOURCE_A } };
    return { ok: true, data: {} };
  });
  window.electronAPI = { invoke, platform: 'darwin' };
  return { invoke, calls };
}

describe('App · 标签页与照片来源', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  test('启动后只有一个标签，点 + 变成两个且标题是当前位置', async () => {
    installElectronMock();
    render(<App />);

    expect(await screen.findByRole('tablist')).toBeInTheDocument();
    expect(screen.getAllByRole('tab')).toHaveLength(1);

    await userEvent.click(screen.getByRole('button', { name: '新建标签页' }));

    expect(screen.getAllByRole('tab')).toHaveLength(2);
    expect(screen.getAllByRole('tab')[1]).toHaveTextContent('文件夹');
  });

  function sidebar() {
    return within(screen.getByLabelText('侧栏'));
  }

  test.each([
    ['works', '按原作', '搜索原作名称', 'workId', { id: 'work:原作甲', name: '原作甲', setCount: 1 }],
    ['styles', '按风格', '搜索风格名称或别名', 'styleId', { id: 'style:bunny', name: '兔女郎', setCount: 1 }]
  ])('%s 点卡片进入对应套图，面包屑、Esc 和 ⌘↑ 返回总览',
    async (viewKind, title, placeholder, filter, entity) => {
      const { invoke } = installElectronMock();
      const baseInvoke = invoke.getMockImplementation();
      invoke.mockImplementation(async (channel, ...args) => {
        if (channel === `cos-list-${viewKind}`) return { items: [entity], total: 1 };
        if (channel === 'cos-list-sets') return { items: [], total: 0 };
        return baseInvoke(channel, ...args);
      });
      render(<App />);
      const button = sidebar().getByRole('button', { name: title });
      const openEntity = async () => {
        const card = await screen.findByText(entity.name, { selector: '.grid-card-name' });
        await act(async () => fireEvent.click(card));
      };
      const activeTab = () => screen.getByRole('tab', { selected: true });
      await act(async () => fireEvent.click(button));
      expect(activeTab()).toHaveTextContent(title);
      expect(button).toHaveAttribute('aria-current', 'page');
      expect(screen.getByRole('searchbox')).toHaveAttribute('placeholder', placeholder);

      await openEntity();
      expect(activeTab()).toHaveTextContent(entity.name);
      expect(button).toHaveAttribute('aria-current', 'page');
      expect(invoke).toHaveBeenCalledWith('cos-list-sets', expect.objectContaining({ [filter]: entity.id }));
      const crumb = within(screen.getByLabelText('面包屑')).getByRole('button', { name: title });
      await act(async () => fireEvent.click(crumb));
      expect(activeTab()).toHaveTextContent(title);

      await openEntity();
      await act(async () => fireEvent.keyDown(window, { key: 'Escape' }));
      expect(activeTab()).toHaveTextContent(title);

      await openEntity();
      await act(async () => fireEvent.keyDown(window, { key: 'ArrowUp', metaKey: true }));
      expect(activeTab()).toHaveTextContent(title);
    });

  test('署名的已置顶筛选不随搜索词、标签页或会话恢复而重置', async () => {
    const location = { kind: 'cos-cosers' };
    localStorage.setItem('pav.tabs.v1', JSON.stringify({ tabs: [
      { history: [location], historyIndex: 0 }, { history: [location], historyIndex: 0 }
    ] }));
    const { invoke } = installElectronMock();
    const baseInvoke = invoke.getMockImplementation();
    invoke.mockImplementation((channel, payload) => channel === 'cos-list-cosers'
      ? Promise.resolve({ items: [], total: 0, likedCount: 4 })
      : baseInvoke(channel, payload));
    const view = render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: /^已置顶/ }));
    const search = screen.queryByRole('searchbox') || (() => {
      fireEvent.keyDown(window, { key: 'f', metaKey: true });
      return screen.getByRole('searchbox');
    })();
    fireEvent.change(search, { target: { value: 'Alice' } });
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('cos-list-cosers', expect.objectContaining({
      likedOnly: true, query: 'Alice'
    })));
    expect(screen.getByRole('button', { name: /^已置顶/ })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getAllByRole('tab')[1]);
    expect(screen.getByRole('button', { name: '全部' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getAllByRole('tab')[0]);
    expect(screen.getByRole('button', { name: /^已置顶/ })).toHaveAttribute('aria-pressed', 'true');
    view.unmount();
    render(<App />);
    expect(await screen.findByRole('button', { name: /^已置顶/ })).toHaveAttribute('aria-pressed', 'true');
  });

  test('收藏里的下一套跳过已删和离线项，回翻也跳过且不删除收藏', async () => {
    const queue = ['first', 'deleted', 'offline', 'last'].map(id => ({ collection: 'albums', id, name: id }));
    const location = { kind: 'cos-set', setId: 'first', origin: { viewKind: 'favorites', queue, index: 0 } };
    localStorage.setItem('pav.tabs.v1', JSON.stringify([{ history: [location], historyIndex: 0 }]));
    const { invoke } = installElectronMock();
    const baseInvoke = invoke.getMockImplementation();
    invoke.mockImplementation(async (channel, payload) => {
      if (channel === 'open-favorite-folder') {
        if (payload.id === 'deleted') return null;
        if (payload.id === 'offline') throw new Error('盘未连接');
        return { kind: 'cos-set', setId: payload.id };
      }
      if (channel === 'cos-get-set-images') return { images: [], totalCount: 0 };
      if (channel === 'cos-get-set') return { id: payload, displayName: `作品 ${payload}` };
      return baseInvoke(channel, payload);
    });
    render(<App />);
    await screen.findByText('作品 first');
    fireEvent.click(screen.getByRole('button', { name: '下一套' }));
    expect(await screen.findByText('作品 last')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'a' });
    expect(await screen.findByText('作品 first')).toBeInTheDocument();
    expect(invoke.mock.calls.filter(([channel]) => channel === 'open-favorite-folder').map(([, item]) => item.id))
      .toEqual(['deleted', 'offline', 'last', 'offline', 'deleted', 'first']);
    expect(invoke).not.toHaveBeenCalledWith('save-favorites', expect.anything(), expect.anything());
  });

  test('切到新位置后，旧收藏翻套请求不继续探测也不覆盖新位置', async () => {
    const queue = ['first', 'delayed', 'last'].map(id => ({ collection: 'albums', id, name: id }));
    const location = { kind: 'cos-set', setId: 'first', origin: { viewKind: 'favorites', queue, index: 0 } };
    localStorage.setItem('pav.tabs.v1', JSON.stringify([{ history: [location], historyIndex: 0 }]));
    const { invoke } = installElectronMock();
    const baseInvoke = invoke.getMockImplementation();
    let settle;
    const delayed = new Promise(resolve => { settle = resolve; });
    invoke.mockImplementation(async (channel, payload) => {
      if (channel === 'open-favorite-folder') return payload.id === 'delayed' ? delayed : { kind: 'cos-set', setId: 'last' };
      if (channel === 'cos-get-set-images') return { images: [], totalCount: 0 };
      if (channel === 'cos-get-set') return { id: payload, displayName: `作品 ${payload}` };
      return baseInvoke(channel, payload);
    });
    render(<App />);
    await screen.findByText('作品 first');
    fireEvent.keyDown(window, { key: 'd' });
    expect(invoke).toHaveBeenCalledWith('open-favorite-folder', { collection: 'albums', id: 'delayed' });
    fireEvent.click(sidebar().getByRole('button', { name: '我的收藏' }));
    await act(async () => settle(null));
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('我的收藏');
    expect(invoke).not.toHaveBeenCalledWith('open-favorite-folder', { collection: 'albums', id: 'last' });
    expect(screen.queryByText(/没有可打开的收藏/)).not.toBeInTheDocument();
  });

  test.each([false, true])('从收藏进 Cos 套图并可切下一套（普通来源已登记：%s）', async (hasSource) => {
    const { invoke } = installElectronMock({ sources: hasSource ? [SOURCE_A] : [] });
    const baseInvoke = invoke.getMockImplementation();
    invoke.mockImplementation(async (channel, payload, ...args) => {
      if (channel === 'load-favorites') return {
        albums: [{
          id: 'cos-favorite',
          kind: 'photoSet',
          path: '/A/firefly',
          name: '收藏的 Cos 套图',
          cosSetId: 'firefly',
          ...(hasSource ? { sourceId: SOURCE_A.sourceId, relativePath: 'firefly' } : {})
        }, { id: 'next-favorite', kind: 'photoSet', path: '/A/next', name: '下一套收藏', cosSetId: 'next' }]
      };
      if (channel === 'open-favorite-folder') {
        return { kind: 'cos-set', setId: payload.id === 'cos-favorite' ? 'firefly' : 'next' };
      }
      if (channel === 'cos-get-set-images') return { images: [], totalCount: 0 };
      if (channel === 'cos-get-set') return { id: payload, displayName: payload === 'firefly' ? '流萤套图' : '下一套作品' };
      if (channel === 'cos-list-set-ids') return ['firefly', 'next'];
      return baseInvoke(channel, payload, ...args);
    });
    render(<App />);

    await userEvent.click(sidebar().getByRole('button', { name: '我的收藏' }));
    const favorite = await screen.findByText('收藏的 Cos 套图');
    expect(screen.queryByText('位置不可用')).not.toBeInTheDocument();
    await userEvent.click(favorite);

    expect(await screen.findByText('流萤套图')).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledWith('open-favorite-folder', { collection: 'albums', id: 'cos-favorite' });
    expect(invoke).toHaveBeenCalledWith('cos-get-set-images', 'firefly', expect.any(Object));
    const next = screen.getByRole('button', { name: '下一套' });
    await waitFor(() => expect(next).toBeEnabled());
    await userEvent.click(next);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('cos-get-set-images', 'next', expect.any(Object)));
  });

  test('旧收藏仍按普通来源打开，不尝试把路径解释成 Cos 套图', async () => {
    const { invoke } = installElectronMock();
    const baseInvoke = invoke.getMockImplementation();
    invoke.mockImplementation(async (channel, payload) => {
      if (channel === 'load-favorites') return {
        albums: [{
          id: 'legacy-favorite',
          kind: 'photoSet',
          path: '/A/legacy',
          name: '旧收藏',
          sourceId: SOURCE_A.sourceId,
          relativePath: 'legacy'
        }]
      };
      if (channel === 'open-favorite-folder') return { kind: 'folder', source: SOURCE_A, relativePath: 'legacy' };
      return baseInvoke(channel, payload);
    });
    render(<App />);

    await userEvent.click(sidebar().getByRole('button', { name: '我的收藏' }));
    await userEvent.click(await screen.findByText('旧收藏'));

    await waitFor(() => expect(invoke).toHaveBeenCalledWith(
      'get-directory-level-v1', expect.objectContaining({
        ref: { sourceId: SOURCE_A.sourceId, relativePath: 'legacy' }
      })
    ));
    expect(invoke.mock.calls.some(([channel]) => channel === 'cos-get-set-images')).toBe(false);
  });

  test('关闭标签后回到剩下的那个标签，关掉最后一个会留下一个空白标签', async () => {
    installElectronMock();
    render(<App />);
    await screen.findByRole('tablist');

    await userEvent.click(screen.getByRole('button', { name: '新建标签页' }));
    expect(screen.getAllByRole('tab')).toHaveLength(2);

    await userEvent.click(screen.getAllByRole('button', { name: '关闭 文件夹' })[0]);
    expect(screen.getAllByRole('tab')).toHaveLength(1);

    await userEvent.click(screen.getAllByRole('button', { name: '关闭 文件夹' })[1]);
    expect(screen.getAllByRole('tab')).toHaveLength(1);
  });

  test('打开文件夹：选目录 → 注册来源 → 三选一，选「新标签页」后多一个标签', async () => {
    const { calls } = installElectronMock();
    render(<App />);
    await screen.findByRole('tablist');

    await userEvent.click(sidebar().getByRole('button', { name: '打开文件夹' }));

    const menu = await screen.findByRole('menu', { name: '选择打开方式' });
    expect(menu).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '在当前标签页打开' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '在新标签页打开' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '在新窗口中打开' })).toBeInTheDocument();

    expect(calls.map(([channel]) => channel)).toEqual(
      expect.arrayContaining(['select-directory', 'save-source-root-v1'])
    );

    await userEvent.click(screen.getByRole('menuitem', { name: '在新标签页打开' }));

    await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(2));
    // 新来源出现在侧栏
    expect(sidebar().getByText('new-root')).toBeInTheDocument();
  });

  test('移除来源：菜单写明不会删磁盘，确认后侧栏少一条且调用移除通道', async () => {
    const { calls } = installElectronMock();
    render(<App />);
    await screen.findByRole('tablist');
    await sidebar().findByText('A-库');

    await userEvent.click(sidebar().getByRole('button', { name: '移除来源 A-库' }));

    const menu = await screen.findByRole('menu', { name: '移除照片来源' });
    expect(menu).toHaveTextContent('不会删除磁盘文件');

    await userEvent.click(screen.getByRole('menuitem', { name: /移除「A-库」/ }));

    await waitFor(() => expect(sidebar().queryByText('A-库')).not.toBeInTheDocument());
    expect(calls.some(([channel, payload]) => (
      channel === 'remove-source-root-v1' && payload.sourceId === 'src_a'
    ))).toBe(true);
  });

  test('窄窗口手动展开侧栏后保持展开，拉宽时按默认规则恢复', async () => {
    const originalWidth = window.innerWidth;
    window.innerWidth = 1200;
    try {
      installElectronMock();
      render(<App />);
      const sidebar = screen.getByLabelText('侧栏');
      const resize = (width) => {
        window.innerWidth = width;
        window.dispatchEvent(new Event('resize'));
      };

      expect(sidebar).toHaveAttribute('data-collapsed', 'false');
      resize(1000);
      await screen.findByRole('button', { name: '显示侧栏' });
      await userEvent.click(screen.getByRole('button', { name: '显示侧栏' }));
      expect(sidebar).toHaveAttribute('data-collapsed', 'false');
      await userEvent.click(screen.getByRole('button', { name: '隐藏侧栏' }));
      expect(sidebar).toHaveAttribute('data-collapsed', 'true');

      resize(1200);
      await waitFor(() => expect(sidebar).toHaveAttribute('data-collapsed', 'false'));
      await userEvent.click(screen.getByRole('button', { name: '隐藏侧栏' }));
      resize(1500);
      await waitFor(() => expect(sidebar).toHaveAttribute('data-collapsed', 'true'));
    } finally {
      window.innerWidth = originalWidth;
    }
  });

  test('前进后退按钮在初始状态下是禁用的', async () => {
    installElectronMock();
    render(<App />);
    await screen.findByRole('tablist');

    expect(screen.getByRole('button', { name: '后退' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '前进' })).toBeDisabled();
  });

  test('⌘, 打开设置、⌘W 关闭标签、⌘↑ 返回上一级都由全局快捷键接管', async () => {
    const { calls } = installElectronMock();
    render(<App />);
    await screen.findByRole('tablist');

    await userEvent.keyboard('{Meta>},{/Meta}');
    expect(calls.some(([channel]) => channel === 'open-settings-window')).toBe(true);

    await userEvent.click(screen.getByRole('button', { name: '新建标签页' }));
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    await userEvent.keyboard('{Meta>}w{/Meta}');
    expect(screen.getAllByRole('tab')).toHaveLength(1);
  });

  test('输入框里不触发返回导航，但 ⌘W 在最后一个标签仍关闭窗口', async () => {
    installElectronMock();
    // jsdom 的 window.close 会拆掉整个测试窗口并清除 user-event 的计时器。
    const close = jest.spyOn(window, 'close').mockImplementation(() => {});
    const input = document.createElement('input');
    try {
      render(<App />);
      await userEvent.click(sidebar().getByRole('button', { name: '我的收藏' }));
      const back = screen.getByRole('button', { name: '后退' });
      expect(back).toBeEnabled();
      document.body.appendChild(input);
      input.focus();
      fireEvent.keyDown(input, { key: '[', metaKey: true });
      expect(back).toBeEnabled();
      await userEvent.keyboard('{Meta>}w{/Meta}');
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      input.remove();
      close.mockRestore();
    }
  });

  test('搜索只有工具栏一个入口：进入文件夹后页头不再有搜索框', async () => {
    const invoke = jest.fn(async (channel) => {
      if (channel === 'load-source-roots-v1') {
        return { ok: true, data: { sources: [{ sourceId: 'src_a', label: 'A-库', rootPath: '/A' }] } };
      }
      if (channel === 'get-directory-level-v1') {
        return {
          ok: true,
          data: {
            locator: { sourceId: 'src_a', relativePath: '', absolutePath: '/A' },
            facts: { childDirectoryCount: 0, directMediaCount: 0 },
            children: [],
            directMedia: [],
            approximate: { coverSamples: [] }
          }
        };
      }
      if (channel === 'list-directory-files-v1') return { ok: true, data: { files: [] } };
      if (channel === 'load-favorites') return { folders: [], albums: [], images: [] };
      return { ok: true, data: {} };
    });
    window.electronAPI = { invoke, platform: 'darwin' };
    if (!window.ResizeObserver) {
      window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    }

    render(<App />);
    await sidebar().findByText('A-库');
    await userEvent.click(sidebar().getByText('A-库').closest('button'));

    const searchBoxes = await screen.findAllByRole('searchbox');
    expect(searchBoxes).toHaveLength(1);
    expect(searchBoxes[0]).toHaveAccessibleName('搜索这个文件夹');
    expect(screen.getByLabelText('窗口工具栏')).toContainElement(searchBoxes[0]);
  });

  test('设置里选「默认列表」后，进入文件夹直接是列表视图', async () => {
    window.localStorage.setItem('photoViewerSettings', JSON.stringify({ defaultViewMode: 'list' }));
    const invoke = jest.fn(async (channel) => {
      if (channel === 'load-source-roots-v1') {
        return { ok: true, data: { sources: [{ sourceId: 'src_a', label: 'A-库', rootPath: '/A' }] } };
      }
      if (channel === 'get-directory-level-v1') {
        return {
          ok: true,
          data: {
            locator: { sourceId: 'src_a', relativePath: '', absolutePath: '/A' },
            facts: { childDirectoryCount: 1, directMediaCount: 0 },
            children: [{
              name: '套图一',
              ref: { sourceId: 'src_a', relativePath: '套图一' },
              status: 'ok',
              facts: { directMediaCount: 0, childDirectoryCount: 0 },
              mtimeMs: 1,
              approximate: { coverSamples: [] }
            }],
            directMedia: [],
            approximate: { coverSamples: [] }
          }
        };
      }
      if (channel === 'list-directory-files-v1') return { ok: true, data: { files: [] } };
      if (channel === 'load-favorites') return { folders: [], albums: [], images: [] };
      return { ok: true, data: {} };
    });
    window.electronAPI = { invoke, platform: 'darwin' };
    if (!window.ResizeObserver) {
      window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    }

    const { container } = render(<App />);
    await sidebar().findByText('A-库');
    await userEvent.click(sidebar().getByText('A-库').closest('button'));

    await waitFor(() => expect(container.querySelector('.folder-list-head')).toBeTruthy());
    expect(container.querySelector('.grid-card')).toBeNull();
    window.localStorage.clear();
  });

  test('标签右键菜单：关闭其他标签页', async () => {
    installElectronMock();
    render(<App />);
    await screen.findByRole('tablist');

    await userEvent.click(screen.getByRole('button', { name: '新建标签页' }));
    await userEvent.click(screen.getByRole('button', { name: '新建标签页' }));
    expect(screen.getAllByRole('tab')).toHaveLength(3);

    const firstTab = screen.getAllByRole('tab')[0];
    fireEvent.contextMenu(firstTab, { clientX: 312, clientY: 146 });
    const menu = await screen.findByRole('menu', { name: '标签页菜单' });
    expect(menu).toHaveStyle({ left: '312px', top: '146px' });
    await userEvent.click(within(menu).getByRole('menuitem', { name: '关闭其他标签页' }));

    expect(screen.getAllByRole('tab')).toHaveLength(1);
  });

  test('标签组：保存后关掉再恢复，标签数量回来', async () => {
    installElectronMock();
    render(<App />);
    await screen.findByRole('tablist');

    await userEvent.click(screen.getByRole('button', { name: '新建标签页' }));
    expect(screen.getAllByRole('tab')).toHaveLength(2);

    fireEvent.contextMenu(screen.getAllByRole('tab')[0]);
    let menu = await screen.findByRole('menu', { name: '标签页菜单' });
    await userEvent.click(within(menu).getByRole('menuitem', { name: '保存当前标签组' }));

    await userEvent.click(screen.getAllByRole('button', { name: '关闭 文件夹' })[1]);
    expect(screen.getAllByRole('tab')).toHaveLength(1);

    fireEvent.contextMenu(screen.getAllByRole('tab')[0]);
    menu = await screen.findByRole('menu', { name: '标签页菜单' });
    await userEvent.click(within(menu).getByRole('menuitem', { name: '恢复已保存标签组' }));

    await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(2));
  });

  test('拖入文件夹：注册为来源并在新标签打开；非文件夹提示', async () => {
    const invoke = jest.fn(async (channel) => {
      if (channel === 'load-source-roots-v1') return { ok: true, data: { sources: [] } };
      if (channel === 'resolve-dropped-folders') return { folders: ['/tmp/raw'], rejected: ['/tmp/a.txt'] };
      if (channel === 'save-source-root-v1') {
        return { ok: true, data: { source: { sourceId: 'src_drop', label: 'raw', rootPath: '/tmp/raw' } } };
      }
      if (channel === 'get-directory-level-v1') {
        return {
          ok: true,
          data: {
            locator: { sourceId: 'src_drop', relativePath: '', absolutePath: '/tmp/raw' },
            facts: { childDirectoryCount: 0, directMediaCount: 0 },
            children: [],
            directMedia: [],
            approximate: { coverSamples: [] }
          }
        };
      }
      if (channel === 'list-directory-files-v1') return { ok: true, data: { files: [] } };
      if (channel === 'load-favorites') return { folders: [], albums: [], images: [] };
      return { ok: true, data: {} };
    });
    window.electronAPI = { invoke, platform: 'darwin' };
    if (!window.ResizeObserver) {
      window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    }

    render(<App />);
    await screen.findByRole('tablist');

    fireEvent.drop(window, { dataTransfer: { files: [{ path: '/tmp/raw' }, { path: '/tmp/a.txt' }] } });

    await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(2));
    expect(invoke.mock.calls.some(([channel]) => channel === 'resolve-dropped-folders')).toBe(true);
    expect(await screen.findByText('只支持拖入文件夹')).toBeInTheDocument();
  });
});

test('restored folder waits for sources and ignores a load superseded by another window', async () => {
  const { invoke } = installElectronMock();
  let finishLoad;
  invoke.mockImplementation((channel) => channel === 'load-source-roots-v1'
    ? new Promise(resolve => { finishLoad = resolve; })
    : Promise.resolve({ ok: true, data: SNAPSHOT }));
  let onSnapshot;
  window.electronAPI.on = (channel, listener) => {
    if (channel === 'source-roots-updated-v1') onSnapshot = listener;
  };
  render(<App startup={{ ephemeral: true, initialLocation: { kind: 'folder', sourceId: SOURCE_A.sourceId, relativePath: '' } }} />);
  expect(screen.queryByText(/照片来源已不存在/)).not.toBeInTheDocument();
  await act(async () => {
    onSnapshot({ contractVersion: 1, revision: 2, sources: [SOURCE_A] });
    onSnapshot({ contractVersion: 1, revision: 1, sources: [] });
    finishLoad({ ok: true, data: { sources: [] } });
  });
  expect(await screen.findByRole('button', { name: SOURCE_A.label })).toBeInTheDocument();
  expect(screen.queryByText(/照片来源已不存在/)).not.toBeInTheDocument();
});
