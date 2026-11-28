import React from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { SHORTCUTS, HELP_GROUPS, helpRowsFor, statusHint } from '../../src/ui/data/shortcuts';
import { loadSettings, SETTINGS_STORAGE_KEY } from '../../src/ui/data/settings';
import SettingsPage from '../../src/ui/features/settings/SettingsPage';
import FolderPage from '../../src/ui/features/folder/FolderPage';

const SOURCE = { sourceId: 'src_a', label: 'A-库', rootPath: '/A' };
const SNAPSHOT = {
  locator: { sourceId: 'src_a', relativePath: '', absolutePath: '/A' },
  facts: { childDirectoryCount: 0, directMediaCount: 0 },
  children: [],
  directMedia: [],
  approximate: { coverSamples: [] }
};

function installMock() {
  window.electronAPI = {
    platform: 'darwin',
    invoke: jest.fn(async (channel) => {
      if (channel === 'get-directory-level-v1') return { ok: true, data: SNAPSHOT };
      if (channel === 'list-directory-files-v1') return { success: true, files: [] };
      if (channel === 'load-favorites') return { folders: [], albums: [], images: [] };
      if (channel === 'get-cache-stats') return { thumbnailService: { disk: { bytes: 0, files: 0 } } };
      if (channel === 'cos-get-status') return { state: 'empty', roots: [], summary: {} };
      return { ok: true, data: {} };
    })
  };
  if (!window.ResizeObserver) {
    window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  }
}

describe('快捷键单一事实源', () => {
  test('各页状态栏文案来自同一张表，且随页面不同', () => {
    expect(statusHint('folder')).toContain('⌘1 网格');
    expect(statusHint('folder')).toContain('⌘2 列表');
    expect(statusHint('folder')).toContain('⌘R 刷新');
    expect(statusHint('folder')).toContain('⌥⌘C 复制路径');
    expect(statusHint('roots')).not.toContain('⌘↑ 上一级');
    expect(statusHint('cosSearch')).toContain('⌘F 搜索');
    // Cos 列表页也能按⌘↑ 上一层（与 Esc 同一目标）
    expect(statusHint('cosSearch')).toContain('⌘↑ 上一级');
    expect(statusHint('cos')).not.toContain('⌘F 搜索');
    expect(statusHint('viewer')).toContain('⌘C / ⌥⌘C 复制文件 / 路径');
    // Esc 只做「上一层」，不再单独占「取消选中」
    expect(SHORTCUTS.escapeBack.keys).toBe('Esc');
    expect(SHORTCUTS.escapeBack.label).toBe('上一层');
    expect(SHORTCUTS.clearSelection).toBeUndefined();
  });

  test('帮助分组里的每个键都在表里', () => {
    for (const group of HELP_GROUPS) {
      expect(group.ids.length).toBeGreaterThan(0);
      for (const row of helpRowsFor(group)) {
        expect(row.keys).toBeTruthy();
        expect(row.label).toBeTruthy();
      }
    }
    const allIds = new Set(HELP_GROUPS.flatMap((group) => group.ids));
    for (const id of Object.keys(SHORTCUTS)) {
      // 状态栏/帮助里出现的键都应有定义；这里只确认定义项被覆盖到帮助或有明确归属
      expect(SHORTCUTS[id].keys).toBeTruthy();
    }
    expect(allIds.size).toBeGreaterThan(20);
  });

  test('文件夹页状态栏用的就是同一份文案', async () => {
    installMock();
    render(
      <FolderPage source={SOURCE} relativePath="" viewMode="list" onOpenFolder={jest.fn()} onOpenRoots={jest.fn()} />
    );
    const footer = await screen.findByRole('contentinfo');
    expect(footer.textContent).toContain(statusHint('folder'));
  });
});

describe('设置窗口 · 快捷键帮助页', () => {
  test('保存单项设置不会覆盖打开窗口后写入的其他字段', async () => {
    installMock();
    const original = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    const store = (settings) => window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    try {
      store({ ...loadSettings(), theme: 'auto', showFilename: true });
      render(<SettingsPage />);

      // Another window has written to storage, but this window hasn't handled its event yet.
      store({ ...loadSettings(), showFilename: false, zoomStep: 0.4 });
      await userEvent.click(screen.getByRole('button', { name: '暗色' }));

      expect(loadSettings()).toMatchObject({ theme: 'dark', showFilename: false, zoomStep: 0.4 });
    } finally {
      if (original === null) window.localStorage.removeItem(SETTINGS_STORAGE_KEY);
      else window.localStorage.setItem(SETTINGS_STORAGE_KEY, original);
    }
  });

  test('有快捷键标签，列出浏览、列表与查看器的键位', async () => {
    installMock();
    render(<SettingsPage />);

    await userEvent.click(screen.getByRole('button', { name: '快捷键' }));
    expect(screen.getByText('浏览与标签')).toBeInTheDocument();
    expect(screen.getByText('文件夹列表')).toBeInTheDocument();
    expect(screen.getByText('大图查看器')).toBeInTheDocument();
    expect(screen.getByText('⌘1')).toBeInTheDocument();
    expect(screen.getByText('Q / ⇧⌘[')).toBeInTheDocument();
    expect(screen.getByText('E / ⇧⌘]')).toBeInTheDocument();
    expect(screen.getByText('Esc / ⌫')).toBeInTheDocument();
    expect(screen.getByText('随机一张')).toBeInTheDocument();
    expect(screen.getByText('缩放 / 适应窗口')).toBeInTheDocument();
    expect(screen.getByText('复制路径')).toBeInTheDocument();
    // 帮助页说明 Esc 是「上一层」，不再写「取消选中」
    expect(screen.getByText('上一层')).toBeInTheDocument();
    expect(screen.queryByText('取消选中')).not.toBeInTheDocument();
  });
});
