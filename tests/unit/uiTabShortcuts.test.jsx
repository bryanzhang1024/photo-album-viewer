import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from '../../src/ui/App';

async function openTabs(count = 3) {
  localStorage.setItem('pav.tabs.v1', JSON.stringify({
    tabs: Array.from({ length: count }, () => ({ history: [{ kind: 'folder', sourceId: 'fixture', relativePath: '' }], historyIndex: 0 })),
    activeIndex: 0
  }));
  window.electronAPI = {
    platform: 'darwin',
    invoke: jest.fn(async (channel) => {
      if (channel === 'load-source-roots-v1') return { ok: true, data: { sources: [{ sourceId: 'fixture', rootPath: '/fixture', label: '测试目录' }] } };
      if (channel === 'get-directory-level-v1') return { ok: true, data: {
        children: [], directMedia: [{ name: 'photo.png', relativePath: 'photo.png' }],
        facts: { childDirectoryCount: 0, directMediaCount: 1 }
      } };
      if (channel === 'list-directory-files-v1') return { success: true, files: [] };
      if (channel === 'load-favorites') return { folders: [], albums: [], images: [] };
      return { ok: true, data: {} };
    })
  };
  render(<App />);
  await screen.findByRole('tablist');
}

const active = (index) => expect(screen.getAllByRole('tab')[index]).toHaveAttribute('aria-selected', 'true');
beforeEach(() => localStorage.clear());

test('Q/E 双向切换并在两端循环，大小写不影响', async () => {
  await openTabs();
  for (const [key, index] of [['e', 1], ['E', 2], ['e', 0], ['q', 2], ['Q', 1], ['q', 0]]) {
    fireEvent.keyDown(window, { key });
    await waitFor(() => active(index));
  }
});

test('单标签 Q/E 保持原标签', async () => {
  await openTabs(1);
  fireEvent.keyDown(window, { key: 'q' });
  fireEvent.keyDown(window, { key: 'e' });
  active(0);
  expect(screen.getAllByRole('tab')).toHaveLength(1);
});

test.each([
  { metaKey: true }, { ctrlKey: true }, { altKey: true }, { shiftKey: true },
  { isComposing: true }, { keyCode: 229 }
])('组合键或输入法事件不切换：%j', async (options) => {
  await openTabs();
  fireEvent.keyDown(window, { key: 'e', ...options });
  active(0);
});

test.each(['input', 'textarea', 'div'])('%s 编辑区域的 Q/E 不切换', async (tag) => {
  await openTabs();
  const target = document.createElement(tag);
  if (tag === 'div') Object.defineProperty(target, 'isContentEditable', { value: true });
  document.body.appendChild(target);
  try {
    fireEvent.keyDown(target, { key: 'e' });
    fireEvent.keyDown(target, { key: 'q' });
    active(0);
  } finally { target.remove(); }
});

test('标签菜单打开时 Q/E 不切换', async () => {
  await openTabs();
  fireEvent.contextMenu(screen.getAllByRole('tab')[0]);
  await screen.findByRole('menu', { name: '标签页菜单' });
  fireEvent.keyDown(window, { key: 'e' });
  active(0);
});

test('已消费的 Q/E 不切换，原切标签组合键仍可用', async () => {
  await openTabs();
  const event = new KeyboardEvent('keydown', { key: 'e', bubbles: true, cancelable: true });
  event.preventDefault();
  fireEvent(window, event);
  active(0);
  fireEvent.keyDown(window, { key: ']', metaKey: true, shiftKey: true });
  await waitFor(() => active(1));
  fireEvent.keyDown(window, { key: '[', metaKey: true, shiftKey: true });
  await waitFor(() => active(0));
});

test('大图 Q/E 仍旋转，背后标签保持不动', async () => {
  await openTabs();
  fireEvent.click((await screen.findByText('photo.png')).closest('.grid-card'));
  const image = screen.getByRole('dialog', { name: '大图查看器' }).querySelector('.viewer-stage img');
  fireEvent.keyDown(window, { key: 'e' });
  await waitFor(() => expect(image.style.transform).toContain('rotate(90deg)'));
  active(0);
  fireEvent.keyDown(window, { key: 'q' });
  await waitFor(() => expect(image.style.transform).toContain('rotate(0deg)'));
  active(0);
});
