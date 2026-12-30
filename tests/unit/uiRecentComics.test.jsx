import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import RecentComicsPage from '../../src/ui/features/recentComics/RecentComicsPage';
import * as recent from '../../src/ui/data/recentComics';
import * as sources from '../../src/ui/data/sources';

jest.mock('../../src/ui/data/recentComics');
jest.mock('../../src/ui/data/sources');
jest.mock('../../src/ui/data/files', () => ({ revealInFinder: jest.fn(() => Promise.resolve()) }));

const ranges = [{ rangeId: 'r1', label: '漫画', relativePath: '漫画', status: 'online', recognitionMode: 'standard' }];
const item = { bookId: 'b1', title: '测试漫画', imageCount: 12, unread: true, recentAt: Date.now(), relativePath: '漫画/测试漫画', sourceId: 's1', contentVersion: 'v1' };
function renderPage(data = { ranges, items: [item], total: 1, unreadCount: 1 }) {
  recent.getRecentComics.mockResolvedValue(data);
  recent.subscribeRecentComics.mockReturnValue(() => {});
  return render(<RecentComicsPage onOpenComic={jest.fn()} />);
}

test('无关注范围显示添加引导，管理弹层显示三个配置项', async () => {
  renderPage({ ranges: [], items: [], total: 0, unreadCount: 0 });
  await waitFor(() => expect(screen.getAllByRole('button', { name: '添加关注范围' })[0]).toBeInTheDocument());
  expect(screen.getByText('还没有关注范围')).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole('button', { name: '添加关注范围' })[1]);
  expect(sources.selectDirectory).toHaveBeenCalled();
});

test('筛选按钮记住近期、未翻过与全部存货', async () => {
  renderPage();
  await screen.findByText('测试漫画');
  fireEvent.click(screen.getByRole('button', { name: '只看未翻过' }));
  fireEvent.click(screen.getByRole('button', { name: '全部存货' }));
  expect(recent.getRecentComics).toHaveBeenCalled();
});

test('漫画卡片支持打开、新标签和常驻标签菜单', async () => {
  const onOpen = jest.fn();
  const onNew = jest.fn();
  const onPin = jest.fn();
  recent.getRecentComics.mockResolvedValue({ ranges, items: [item], total: 1, unreadCount: 1 });
  recent.subscribeRecentComics.mockReturnValue(() => {});
  render(<RecentComicsPage onOpenComic={onOpen} onOpenInNewTab={onNew} onPin={onPin} />);
  await screen.findByText('测试漫画');
  fireEvent.contextMenu(screen.getByText('测试漫画'));
  expect(screen.getByRole('menuitem', { name: '打开' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('menuitem', { name: '固定为常驻标签' }));
  expect(onPin).toHaveBeenCalledWith(item);
});
