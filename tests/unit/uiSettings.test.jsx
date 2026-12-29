import { mockOrientationProbes, testImageUrl } from '../helpers/viewerOrientationMock';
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

  test('默认双页：不用按 V，方向确认后自动配对', async () => {
    setSettings({ defaultDualPageViewer: true });
    window.electronAPI.getLocalImageUrl = testImageUrl;
    const probe = mockOrientationProbes();
    try {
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
      await probe.complete('1.jpg', '2.jpg');
      expect(screen.getByText(/1–2 \/ 3/)).toBeInTheDocument();
    } finally {
      probe.restore();
    }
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

  test('红心文件夹默认置顶，已有设置缺少字段时也继承默认值', () => {
    expect(loadSettings().pinFavoriteFolders).toBe(true);
    setSettings({ settingsVersion: 2, homeSortGrouping: 'mixed' });
    expect(loadSettings()).toMatchObject({ settingsVersion: 2, homeSortGrouping: 'mixed', pinFavoriteFolders: true });
  });

  test('浏览设置可以关闭并重新打开红心文件夹置顶', async () => {
    render(<SettingsPage />);
    await userEvent.click(screen.getByRole('button', { name: '浏览' }));
    const toggle = screen.getByRole('button', { name: '红心文件夹置顶' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');

    for (const enabled of [false, true]) {
      await userEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-pressed', String(enabled));
      expect(JSON.parse(localStorage.getItem('photoViewerSettings')).pinFavoriteFolders).toBe(enabled);
    }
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

test.each([
  [{ status: 'ok', count: 0, size: 0 }, '0 B · 0 项'],
  [{ status: 'error', error: 'permission denied' }, '读取失败'],
  [{ status: 'partial', count: 2, size: 100 }, '部分可读：100 B · 2 项'],
  [{ status: 'partial', count: 0, size: 0 }, '部分可读，统计不完整']
])('设置区分缩略图缓存统计状态 %j', async (disk, summary) => {
  window.electronAPI = { invoke: jest.fn(async (channel) => (
    channel === 'get-cache-stats' ? { success: true, thumbnailService: { disk } } : null
  )) };
  render(<SettingsPage />);
  await userEvent.click(screen.getByRole('button', { name: '缓存' }));
  expect(await screen.findByText(summary)).toBeVisible();
  if (disk.status !== 'ok') expect(screen.queryByText('0 B · 0 项')).not.toBeInTheDocument();
});

test.each([
  [{ success: false, deletedCount: 0, failedCount: 1, partial: false }, '未能清除缓存，请重试。', 3],
  [{ success: false, deletedCount: 2, failedCount: 1, partial: true }, '已清除 2 项，另有 1 项未能删除。', 1]
])('缩略图缓存清理明确反馈 %j', async (result, message, remaining) => {
  let reads = 0;
  window.electronAPI = { invoke: jest.fn(async (channel) => {
    if (channel === 'clear-thumbnail-cache') return result;
    if (channel === 'get-cache-stats') {
      const count = reads++ === 0 ? 3 : remaining;
      return { thumbnailService: { disk: { size: count * 100, count } } };
    }
    return null;
  }) };
  render(<SettingsPage />);
  await userEvent.click(screen.getByRole('button', { name: '缓存' }));
  expect(await screen.findByText('300 B · 3 项')).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: '清除缩略图缓存' }));
  expect(await screen.findByRole('status')).toHaveTextContent(message);
  if (result.partial) expect(await screen.findByText('100 B · 1 项')).toBeVisible();
});

test('设置的图库页显示配置错误，不把读坏的配置当成空库', async () => {
  const configError = '无法读取 Cos 图库位置配置，原文件已保留。';
  window.electronAPI = { invoke: jest.fn(async (channel) => (
    channel === 'cos-get-status'
      ? { state: 'error', configError, summary: { setCount: 0, characterCount: 0, coserCount: 0 }, roots: [] }
      : null
  )) };
  render(<SettingsPage />);
  await userEvent.click(screen.getByRole('button', { name: '图库' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(configError);
  expect(screen.queryByText(/0 套/)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '刷新图库' })).not.toBeInTheDocument();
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
