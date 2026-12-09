import { act, renderHook } from '@testing-library/react';
import useTabSession, { useTabPage } from '../../src/ui/hooks/useTabSession';

test('旧会话的同级提示不再隔离文件夹的搜索与滚动；历史仍完整', () => {
  const folder = { kind: 'folder', sourceId: 'source', relativePath: 'parent/album' };
  const legacy = { ...folder, siblings: ['parent/archive', folder.relativePath] };
  const archive = { ...folder, relativePath: 'parent/archive' };
  const history = [{ kind: 'favorites' }, legacy, archive, folder];
  const restoredHistory = [{ kind: 'favorites' }, folder, archive, folder];
  const grid = { anchor: 'image:a', index: 1, count: 60, top: 45, offset: 5 };
  const list = { ...grid, top: 160 };
  localStorage.setItem('pav.tabs.v1', JSON.stringify({
    tabs: [{
      history, historyIndex: 1,
      browsing: {
        version: 1,
        queries: [[legacy, 'old query'], [folder, 'alternate query']],
        memories: [[legacy, 'old query', { grid }], [folder, 'old query', { list }]]
      }
    }],
    activeIndex: 0
  }));
  const { result, unmount } = renderHook(() => {
    const session = useTabSession({ ephemeral: false });
    const activeTab = session.tabs.find(tab => tab.id === session.activeTabId);
    return { ...session, activeTab, ...useTabPage(session, activeTab) };
  });
  expect(result.current.activeTab.history).toEqual(restoredHistory);
  expect(result.current.searchQuery).toBe('old query');
  expect(result.current.scrollMemory).toMatchObject({ grid, list });
  const { memoryKey, setTabs } = result.current;
  act(() => setTabs(tabs => tabs.map(tab => ({ ...tab, historyIndex: 3 }))));
  expect(result.current.memoryKey).toBe(memoryKey);
  expect(result.current.searchQuery).toBe('old query');
  expect(result.current.scrollMemory).toMatchObject({ grid, list });
  unmount();
  expect(JSON.parse(localStorage.getItem('pav.tabs.v1')).tabs[0]).toMatchObject({
    history: restoredHistory, historyIndex: 3,
    browsing: { queries: [[folder, 'old query']], memories: [[folder, 'old query', { grid, list }]] }
  });
});
