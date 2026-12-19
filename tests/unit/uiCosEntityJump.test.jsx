/** @jest-environment jsdom */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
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
