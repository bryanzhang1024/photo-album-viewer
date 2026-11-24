import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import FavoritesPage from '../../src/ui/features/favorites/FavoritesPage';

const DATA = {
  folders: [
    { id: 'f1', kind: 'folder', path: '/A/x', name: '收藏的文件夹', addedAt: 3, imageCount: 8, sourceId: 'src_a', relativePath: 'x' }
  ],
  albums: [
    { id: 'a1', kind: 'photoSet', path: '/A/y', name: '收藏的相簿', addedAt: 2, imageCount: 5, sourceId: 'src_a', relativePath: 'y' }
  ],
  images: [
    { id: 'i1', path: '/A/x/1.jpg', name: '1.jpg', size: 2048, addedAt: 1, albumName: 'x' }
  ]
};

function installMock() {
  window.electronAPI = {
    platform: 'darwin',
    invoke: jest.fn(async (channel) => {
      if (channel === 'load-favorites') return JSON.parse(JSON.stringify(DATA));
      if (channel === 'save-favorites') return { success: true };
      return { ok: true, data: {} };
    })
  };
}

describe('收藏页', () => {
  beforeEach(() => {
    window.localStorage.clear();
    installMock();
  });

  test('文件夹与相簿共用「文件夹」词，不再混用「相簿」', async () => {
    render(<FavoritesPage />);
    await screen.findByText('收藏的文件夹');
    expect(screen.getAllByText(/文件夹/).length).toBeGreaterThan(0);
    expect(screen.queryByText('相簿')).not.toBeInTheDocument();
  });

  test('图片标签支持列表视图（4.0 里点了没反应）', async () => {
    const { container } = render(<FavoritesPage />);
    await screen.findByText('收藏的文件夹');

    await userEvent.click(screen.getByRole('button', { name: /图片/ }));
    await waitFor(() => expect(container.querySelector('.card-grid')).toBeTruthy());

    await userEvent.click(screen.getByRole('button', { name: '列表视图' }));
    await waitFor(() => expect(container.querySelectorAll('.fav-row').length).toBe(1));
    expect(container.querySelector('.card-grid')).toBeNull();
  });

  test('收藏页可切换排序字段与方向', async () => {
    render(<FavoritesPage />);
    await screen.findByText('收藏的文件夹');

    const select = screen.getByRole('combobox', { name: '排序' });
    await userEvent.selectOptions(select, 'name');
    expect(select).toHaveValue('name');

    // 默认按收藏时间倒序，点一下变升序
    await userEvent.click(screen.getByRole('button', { name: /降序，点击改为升序/ }));
    expect(screen.getByRole('button', { name: /升序，点击改为降序/ })).toHaveAttribute('aria-pressed', 'false');
  });

  test('图片收藏不提供张数排序，回文件夹后仍可用', async () => {
    window.localStorage.setItem('pav.favsort.field', 'imageCount');
    render(<FavoritesPage />);
    await screen.findByText('收藏的文件夹');
    const select = screen.getByRole('combobox', { name: '排序' });
    expect(select).toHaveValue('imageCount');

    await userEvent.click(screen.getByRole('button', { name: '图片 1' }));
    expect(within(select).queryByRole('option', { name: '张数' })).not.toBeInTheDocument();
    expect(select).toHaveValue('addedAt');

    await userEvent.click(screen.getByRole('button', { name: '文件夹 2' }));
    expect(within(select).getByRole('option', { name: '张数' })).toBeInTheDocument();
    await userEvent.selectOptions(select, 'imageCount');
    expect(select).toHaveValue('imageCount');
  });

  test('收藏查看器按当前图片显示所属和目录，删除后继续显示剩余图片', async () => {
    const images = [
      { ...DATA.images[0], albumName: '第一套', albumPath: '/old/x', addedAt: 2 },
      { id: 'i2', path: '/B/y/2.jpg', name: '2.jpg', addedAt: 1 }
    ];
    window.electronAPI.invoke.mockImplementation(async (channel) => {
      if (channel === 'load-favorites') return { ...DATA, images };
      if (channel === 'trash-image') return { success: true };
      return { ok: true };
    });
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      render(<FavoritesPage />);
      await userEvent.click(await screen.findByRole('button', { name: '图片 2' }));
      await userEvent.click(screen.getByText('2.jpg'));
      const viewer = within(screen.getByRole('dialog', { name: '大图查看器' }));
      await userEvent.keyboard('i');
      expect(viewer.getByText('y', { exact: true })).toBeInTheDocument();
      expect(viewer.getByText('/B/y')).toBeInTheDocument();

      await userEvent.click(viewer.getByRole('button', { name: '上一张' }));
      expect(viewer.getByText('第一套')).toBeInTheDocument();
      expect(viewer.getByText('/A/x')).toBeInTheDocument();

      await userEvent.click(viewer.getByRole('button', { name: '下一张' }));
      await userEvent.keyboard('{Delete}');
      await waitFor(() => expect(screen.queryByText('2.jpg')).not.toBeInTheDocument());
      expect(viewer.getByText('· 1 / 1')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '图片 1' })).toBeInTheDocument();

      await userEvent.keyboard('{Delete}');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(screen.getByText('还没有收藏图片。')).toBeInTheDocument();
    } finally {
      confirm.mockRestore();
    }
  });

  test('网格卡片与文件夹页共用同一套卡片（S4）', async () => {
    const { container } = render(<FavoritesPage />);
    await screen.findByText('收藏的文件夹');

    const cards = container.querySelectorAll('.grid-card');
    expect(cards.length).toBe(2);
    expect(container.querySelector('.fav-card')).toBeNull();
    expect(cards[0].querySelector('.grid-card-cover')).toBeTruthy();
    expect(cards[0].querySelector('.grid-card-name').textContent).toBe('收藏的文件夹');
    expect(cards[0].querySelector('.grid-card-meta').textContent).toBe('文件夹 · 8 张');
    // 收藏页的卡都是已收藏状态，心形常显
    expect(cards[0].querySelector('.card-heart.favorited')).toBeTruthy();
  });
});
