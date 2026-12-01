import React from 'react';
import { act, render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import GridCard from '../../src/ui/features/folder/GridCard';
import ImageViewer from '../../src/ui/components/ImageViewer';
import SettingsPage from '../../src/ui/features/settings/SettingsPage';
import { loadSettings } from '../../src/ui/data/settings';

function setSettings(next) {
  window.localStorage.setItem('photoViewerSettings', JSON.stringify(next));
}

const CARD = { kind: 'folder', key: 'f1', name: '套图一', relativePath: '套图一', childCount: 0, imageCount: 3, coverSamples: [] };

describe('设置真的生效', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.electronAPI = {
      platform: 'darwin',
      invoke: jest.fn(async (channel) => {
        if (channel === 'load-favorites') return { folders: [], albums: [], images: [] };
        return { success: true };
      })
    };
  });

  test('关掉「显示文件名」后卡片不再显示名字', () => {
    setSettings({ showFilename: false });
    render(<GridCard item={CARD} rootPath="/A" width={160} coverHeight={200} showFilename={false} />);
    expect(screen.queryByText('套图一')).not.toBeInTheDocument();
  });

  test('默认双页：查看器一打开就是双页', () => {
    setSettings({ defaultDualPageViewer: true });
    render(
      <ImageViewer
        images={[
          { path: '/A/1.jpg', name: '1.jpg' },
          { path: '/A/2.jpg', name: '2.jpg' },
          { path: '/A/3.jpg', name: '3.jpg' }
        ]}
        initialIndex={0}
        title="套图"
        albumPath="/A"
        albumName="套图"
        onClose={jest.fn()}
      />
    );
    expect(screen.getByText(/1–2 \/ 3/)).toBeInTheDocument();
  });

  test('旧方向设置不影响自动右旋和 Q/E 的物理方向', async () => {
    setSettings({ rotationDirection: 'left', autoRotateDirection: 'left', autoRotateVerticalImages: true });
    const { container } = render(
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
    Object.defineProperties(image, { naturalWidth: { value: 400 }, naturalHeight: { value: 600 } });
    fireEvent.load(image);
    expect(image.style.transform).toContain('rotate(90deg)');
    await userEvent.keyboard('q');
    expect(image.style.transform).toContain('rotate(0deg)');
    await userEvent.keyboard('e');
    expect(image.style.transform).toContain('rotate(90deg)');
    expect(loadSettings()).not.toHaveProperty('rotationDirection');
    expect(loadSettings()).not.toHaveProperty('autoRotateDirection');
  });

  test('封面策略为「总是拼贴」时，单图文件夹也用拼贴容器', () => {
    const item = { ...CARD, childCount: 0, coverSamples: ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg'] };
    const { container } = render(
      <GridCard item={item} rootPath="/A" width={160} coverHeight={200} coverMode="collage" />
    );
    expect(container.querySelector('.collage')).toBeTruthy();
  });

  test('老设置没有版本号时，mixed 会迁移成新的默认分组并写回', () => {
    window.localStorage.setItem('photoViewerSettings', JSON.stringify({ homeSortGrouping: 'mixed', theme: 'dark' }));
    const settings = loadSettings();
    expect(settings.homeSortGrouping).toBe('grouped');
    expect(settings.theme).toBe('dark');
    const stored = JSON.parse(window.localStorage.getItem('photoViewerSettings'));
    expect(stored.homeSortGrouping).toBe('grouped');
    expect(stored.settingsVersion).toBe(2);
  });

  test('已经有版本号的设置不再被改写', () => {
    window.localStorage.setItem('photoViewerSettings', JSON.stringify({
      homeSortGrouping: 'mixed', settingsVersion: 2
    }));
    expect(loadSettings().homeSortGrouping).toBe('mixed');
  });
});

test.each([
  ['缓存', 'get-cache-stats', { thumbnailService: { disk: { size: 100, count: 1 } } }, /100 B/],
  ['图库', 'cos-get-status', { summary: { setCount: 1, characterCount: 2, coserCount: 3 } }, /1 套/]
])('设置的%s读取失败后可重试', async (tab, wantedChannel, response, summary) => {
  let reads = 0;
  window.electronAPI = { invoke: jest.fn(async (channel) => {
    if (channel !== wantedChannel) return null;
    if (++reads === 1) throw new Error('fixture read failure');
    return response;
  }) };
  render(<SettingsPage />);
  await userEvent.click(screen.getByRole('button', { name: tab }));
  expect(await screen.findByText('读取失败')).toBeVisible();
  expect(screen.queryByText('读取中…')).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '重新读取' }));
  expect(await screen.findByText(summary)).toBeVisible();
});


test('设置窗口在跟随系统时实时切换主题，固定主题不受系统变化影响', async () => {
  const originalMatchMedia = window.matchMedia;
  const subscribe = jest.fn();
  const unsubscribe = jest.fn();
  const media = { matches: false, addEventListener: subscribe, removeEventListener: unsubscribe };
  window.matchMedia = jest.fn(() => media);
  try {
    setSettings({ theme: 'auto' });
    render(<SettingsPage />);
    expect(document.documentElement.dataset.theme).toBe('dark');
    const handler = subscribe.mock.calls[0][1];
    media.matches = true;
    act(() => handler());
    expect(document.documentElement.dataset.theme).toBe('light');
    await userEvent.click(screen.getByRole('button', { name: '暗色' }));
    expect(unsubscribe).toHaveBeenCalledWith('change', handler);
    expect(document.documentElement.dataset.theme).toBe('dark');
  } finally {
    window.matchMedia = originalMatchMedia;
  }
});
