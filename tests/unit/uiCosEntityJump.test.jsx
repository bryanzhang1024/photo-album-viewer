/** @jest-environment jsdom */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import CosEntityPage from '../../src/ui/features/cos/CosEntityPage';
import CosSetListPage from '../../src/ui/features/cos/CosSetListPage';
import CosSetAlbumPage from '../../src/ui/features/cos/CosSetAlbumPage';

const { CosCatalogService } = require('../../src/main/services/CosCatalogService');

jest.mock('../../src/ui/components/VirtualGrid', () => function MockVirtualGrid({ items, renderItem }) {
  return <div data-testid="virtual-grid">{items.map(item => renderItem(item, 200, 260))}</div>;
});

jest.mock('../../src/ui/components/CosThumb', () => function MockCosThumb() {
  return <div data-testid="cos-thumb" />;
});

jest.mock('../../src/ui/components/Thumb', () => function MockThumb() {
  return <div data-testid="thumb" />;
});

jest.mock('../../src/ui/data/cos', () => ({
  getStatus: jest.fn(() => Promise.resolve({ roots: [{ id: 'r1', label: 'Cos', status: 'online' }], summary: { setCount: 1, imageCount: 10, characterCount: 1, coserCount: 1 } })),
  listWorks: jest.fn(),
  listStyles: jest.fn(),
  listSets: jest.fn(),
  getSet: jest.fn(),
  getSetImages: jest.fn(() => Promise.resolve({ items: [], total: 0 })),
  listSetIds: jest.fn(() => Promise.resolve([])),
  listRandomSetIds: jest.fn(() => Promise.resolve([])),
  showSetInFolder: jest.fn(() => Promise.resolve({ success: true })),
  getPersonState: jest.fn(() => Promise.resolve({ likedIds: [], syncProblem: null })),
  setPersonLiked: jest.fn(() => Promise.resolve({ likedIds: [] })),
  describeSet: (set) => ({ name: set.displayName, meta: `${set.imageCount} 张` })
}));

jest.mock('../../src/ui/data/ipc', () => ({
  CHANNELS: {
    COS_INDEX_PROGRESS: 'cos:index-progress',
    COS_LIBRARY_UPDATED: 'cos:library-updated',
    COS_SET_UPDATED: 'cos:set-updated',
    FAVORITES_UPDATED: 'favorites:updated'
  },
  subscribe: jest.fn(() => () => {}),
  startImageDrag: jest.fn()
}));

jest.mock('../../src/ui/features/cos/useCosFavorites', () => () => ({
  isAlbumFavorited: () => false,
  isPhotoFavorited: () => false,
  toggleAlbum: jest.fn(),
  togglePhoto: jest.fn(),
  favoriteNotice: ''
}));

jest.mock('../../src/ui/hooks/useSettings', () => () => ({ showFilenames: false }));
jest.mock('../../src/ui/hooks/useBreakpoint', () => () => 'large');
jest.mock('../../src/ui/hooks/useWindowWidth', () => () => 1400);

const cosApi = require('../../src/ui/data/cos');

test.each([
  ['works', 'listWorks', '按原作', '部原作', { id: 'work:其他', name: '其他', setCount: 2 }],
  ['styles', 'listStyles', '按风格', '种风格', { id: 'style:bunny', name: '兔女郎', setCount: 2 }]
])('%s 总览按套数降序、传递搜索与卡片且不显示置顶；恢复本地排序',
  async (kind, fetcher, title, unit, entity) => {
    const preferenceKey = `pav.cos.sort.v1:entities:${kind}`;
    localStorage.removeItem(preferenceKey);
    cosApi[fetcher].mockResolvedValue({ items: [entity], total: 1 });
    const onOpenEntity = jest.fn();
    const view = render(<CosEntityPage kind={kind} searchQuery="keyword" onOpenEntity={onOpenEntity} />);
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(await screen.findByText(`1 ${unit}`)).toBeInTheDocument();
    expect(screen.getByText('2 套')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /置顶/ })).not.toBeInTheDocument();
    expect(cosApi[fetcher]).toHaveBeenLastCalledWith(expect.objectContaining({
      sortBy: 'setCount', sortDirection: 'desc', query: 'keyword'
    }));
    fireEvent.click(screen.getByText(entity.name));
    expect(onOpenEntity).toHaveBeenCalledWith(entity);

    fireEvent.change(screen.getByRole('combobox', { name: '排序' }), { target: { value: 'name' } });
    fireEvent.click(screen.getByRole('button', { name: '升序，点击改为降序' }));
    await waitFor(() => expect(cosApi[fetcher]).toHaveBeenLastCalledWith(expect.objectContaining({
      sortBy: 'name', sortDirection: 'desc'
    })));
    view.unmount();
    render(<CosEntityPage kind={kind} />);
    expect(await screen.findByText(entity.name)).toBeInTheDocument();
    expect(cosApi[fetcher]).toHaveBeenLastCalledWith(expect.objectContaining({
      sortBy: 'name', sortDirection: 'desc'
    }));
    localStorage.removeItem(preferenceKey);
  });

describe('Cos 署名与角色顺藤摸瓜直点跳转', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('CosCatalogService.toSetDto 输出规范署名实体与角色实体', () => {
    const service = new CosCatalogService();
    service.ingestRecord({
      id: 'set-1',
      displayName: 'G44 | 飞鸟马时',
      originalName: 'G44 | 飞鸟马时',
      kinds: ['sets'],
      cosers: ['G44小号'],
      characters: ['飞鸟马时'],
      looks: [],
      works: ['蔚蓝档案'],
      themes: [],
      type: 'Cos',
      locations: [{ locationId: 'loc-1', rootId: 'r1', relativePath: 'set-1', status: 'online', media: [{ id: 'm1', name: '1.jpg' }] }],
      imageCount: 1,
      lastModified: 1000,
      status: 'online',
      media: [{ id: 'm1', name: '1.jpg' }]
    });

    const plainDto = service.getSet('set-1');
    expect(plainDto.coserEntities).toEqual([{ id: 'coser:G44小号', name: 'G44小号' }]);
    expect(plainDto.characterEntities).toEqual([{ id: 'character:飞鸟马时', name: '飞鸟马时' }]);

    service.setPersonData({
      identity: {
        people: [{ person_id: 'person:g44', canonical_name: 'G44' }],
        automatic_matches: [{ status: 'confirmed', set_id: 'set-1', person_id: 'person:g44', canonical_name: 'G44', original_alias: 'G44小号' }]
      },
      likedIds: ['person:g44']
    });

    const canonicalDto = service.getSet('set-1');
    expect(canonicalDto.coserEntities).toEqual([{ id: 'person:g44', name: 'G44', liked: true, aliases: ['G44小号'] }]);
    expect(canonicalDto.characterEntities).toEqual([{ id: 'character:飞鸟马时', name: '飞鸟马时' }]);
  });

  test('套图卡片直接点署名与角色跳转且不误开套图，支持 Cmd+点击开新标签', async () => {
    const sampleSet = {
      id: 'set-1',
      displayName: 'G44 | 飞鸟马时',
      cosers: ['G44'],
      characters: ['飞鸟马时'],
      coserEntities: [{ id: 'person:g44', name: 'G44', liked: true }],
      characterEntities: [{ id: 'character:飞鸟马时', name: '飞鸟马时' }],
      imageCount: 42
    };
    cosApi.listSets.mockResolvedValue({ items: [sampleSet], total: 1 });
    const onOpenSet = jest.fn();
    const onOpenEntity = jest.fn();

    render(
      <CosSetListPage
        viewKind="all"
        onOpenSet={onOpenSet}
        onOpenEntity={onOpenEntity}
      />
    );

    const coserBtn = await screen.findByRole('button', { name: 'G44' });
    const charBtn = screen.getByRole('button', { name: '飞鸟马时' });

    fireEvent.click(coserBtn);
    expect(onOpenEntity).toHaveBeenLastCalledWith('cosers', { id: 'person:g44', name: 'G44', liked: true }, { newTab: false });
    expect(onOpenSet).not.toHaveBeenCalled();

    fireEvent.click(charBtn, { metaKey: true });
    expect(onOpenEntity).toHaveBeenLastCalledWith('characters', { id: 'character:飞鸟马时', name: '飞鸟马时' }, { newTab: true });
    expect(onOpenSet).not.toHaveBeenCalled();
  });

  test('套图内页头直接展示并可点击署名与角色跳转', async () => {
    cosApi.getSet.mockResolvedValue({
      id: 'set-1',
      displayName: 'Atsuki | 薇薇安',
      cosers: ['Atsuki'],
      characters: ['薇薇安'],
      coserEntities: [{ id: 'person:atsuki', name: 'Atsuki', liked: false }],
      characterEntities: [{ id: 'character:薇薇安', name: '薇薇安' }],
      imageCount: 20,
      status: 'online'
    });
    const onOpenEntity = jest.fn();

    render(
      <CosSetAlbumPage
        setId="set-1"
        setName="Atsuki | 薇薇安"
        onOpenEntity={onOpenEntity}
      />
    );

    const coserBtn = await screen.findByRole('button', { name: 'Atsuki' });
    const charBtn = screen.getByRole('button', { name: '薇薇安' });

    fireEvent.click(coserBtn);
    expect(onOpenEntity).toHaveBeenLastCalledWith('cosers', { id: 'person:atsuki', name: 'Atsuki', liked: false }, { newTab: false });

    fireEvent.click(charBtn, { metaKey: true });
    expect(onOpenEntity).toHaveBeenLastCalledWith('characters', { id: 'character:薇薇安', name: '薇薇安' }, { newTab: true });
  });
});
