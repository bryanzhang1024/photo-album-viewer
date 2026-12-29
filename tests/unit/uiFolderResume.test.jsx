import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../../src/ui/App';
import { openSidebarLibrary, useWideSidebar } from '../helpers/sidebarLibrary';

useWideSidebar();
import { listRecentLocations, recordLocation } from '../../src/ui/data/recentLocations';

const source = { sourceId: 'source', label: '测试相册', rootPath: '/photos' };

function snapshot(relativePath) {
  return {
    status: 'ready',
    ref: { sourceId: source.sourceId, relativePath },
    facts: { directMediaCount: 0, childDirectoryCount: 0 },
    children: [],
    directMedia: [],
    approximate: { coverSamples: [] }
  };
}

beforeEach(() => window.localStorage.clear());

test('仅在目标文件夹读取成功后更新接着看，失败和已经离开的请求均不写入', async () => {
  recordLocation(source.sourceId, 'last-album', 1000);
  let rootRead;
  const invoke = jest.fn(async (channel, payload) => {
    if (channel === 'load-source-roots-v1') return { ok: true, data: { sources: [source] } };
    if (channel === 'get-directory-level-v1') {
      if (payload.ref.relativePath === '' && rootRead) return rootRead;
      return { ok: true, data: snapshot(payload.ref.relativePath) };
    }
    return { ok: true, data: {} };
  });
  window.electronAPI = { invoke, platform: 'darwin' };
  render(<App />);
  openSidebarLibrary();
  const sidebar = within(screen.getByLabelText('侧栏'));
  const sourceButton = await sidebar.findByRole('button', { name: '测试相册' });
  await screen.findByText('last-album');

  let finishRootRead;
  rootRead = new Promise((resolve) => { finishRootRead = resolve; });
  await userEvent.click(sourceButton);
  expect(listRecentLocations()).toEqual([{ sourceId: source.sourceId, relativePath: 'last-album', at: 1000 }]);
  await act(async () => finishRootRead({ ok: false, error: { code: 'ENOENT', message: '外接盘已拔出' } }));
  expect(await screen.findByText('外接盘已拔出')).toBeInTheDocument();
  expect(listRecentLocations()[0].relativePath).toBe('last-album');

  await userEvent.click(sidebar.getByRole('button', { name: '我的收藏' }));
  rootRead = new Promise((resolve) => { finishRootRead = resolve; });
  await userEvent.click(sourceButton);
  await userEvent.click(sidebar.getByRole('button', { name: '我的收藏' }));
  await act(async () => finishRootRead({ ok: true, data: snapshot('') }));
  expect(listRecentLocations()[0].relativePath).toBe('last-album');

  rootRead = null;
  await userEvent.click(sourceButton);
  await waitFor(() => expect(listRecentLocations()[0].relativePath).toBe(''));
});
