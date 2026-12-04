import React, { useCallback, useMemo, useState, useContext, useEffect } from 'react';
import PageHeader from '../../shell/PageHeader';
import StatusBar from '../../shell/StatusBar';
import useBreakpoint from '../../hooks/useBreakpoint';
import CosThumb from '../../components/CosThumb';
import GridCard from '../../components/GridCard';
import VirtualGrid from '../../components/VirtualGrid';
import Menu from '../../components/Menu';
import { StarIcon } from '../../icons';
import PersonSyncStatus from './PersonSyncStatus';
import PersonSetSort from './PersonSetSort';
import { listSets, listSetIds, showSetInFolder } from '../../data/cos';
import { setCardItems, setFavoriteEntry } from './cardItems';
import useCosPagedList from './useCosPagedList';
import useGridSelection from './useGridSelection';
import useCosFavorites from './useCosFavorites';
import { useCosIndexAutoRefresh } from './useCosAutoRefresh';
import useWindowWidth from '../../hooks/useWindowWidth';
import { minWidthForDensity, useCosDensity, useCosSort, useCosSource } from './useCosPrefs';
import CosHeaderControls from './CosHeaderControls';
import './cos.css';
import usePersonLikes from './usePersonLikes';
import useCosListMemory from './useCosListMemory';
import { ScrollMemoryContext } from '../../hooks/useScrollMemory';

const SORT_FIELDS = [
  { key: 'name', label: '名称' },
  { key: 'imageCount', label: '图片' },
  { key: 'lastModified', label: '修改日期' }
];

const ENTRANCE = {
  characters: { label: '按角色', kind: 'cos-characters' },
  cosers: { label: '按署名', kind: 'cos-cosers' }
};

/** 套图列表：按角色 / 按署名 / 全部作品三种入口共用。 */
export default function CosSetListPage({
  viewKind = 'all', entity, returnSetId, returnToken, onOpenSet, onNavigate, searchQuery = '', onSearchChange
}) {
  const breakpoint = useBreakpoint();
  const compactHeader = breakpoint === 'medium' || breakpoint === 'small';
  const [menu, setMenu] = useState(null);

  const pageMemory = useContext(ScrollMemoryContext);
  const personPage = viewKind === 'cosers' && entity?.id && !['coser:__singletons__', 'coser:__unknown__'].includes(entity.id);
  const [sort, setSort] = useCosSort(`sets:${viewKind}:${entity?.id || 'all'}`, personPage ? 'sourceOrder' : 'name', personPage ? `sets:cosers:coser:${entity.name}` : null);
  const [sequenceId, setSequenceId] = useCosSource(entity?.id || 'all');
  const people = usePersonLikes(personPage);
  const [jumpIndex, setJumpIndex] = useState(null);
  const scopeKey = JSON.stringify([sort, sequenceId]);
  const listMemory = useCosListMemory(scopeKey);
  const [density, setDensity] = useCosDensity();
  const windowWidth = useWindowWidth();
  const minItemWidth = minWidthForDensity(density, windowWidth);
  const options = { sortBy: sort.field, sortDirection: sort.direction, ...(sort.field === 'sourceOrder' && sequenceId ? { sequenceId } : {}) };
  if (viewKind === 'characters' && entity?.id) options.characterId = entity.id;
  if (viewKind === 'cosers' && entity?.id) options.coserId = entity.id;
  if (searchQuery) options.query = searchQuery;

  const { metadata, items, total, loading, error, loadMore, reload, hasMore } = useCosPagedList(listSets, options, listMemory);
  const orderInfo = metadata?.orderInfo;
  useEffect(() => {
    if (!returnSetId || (pageMemory && pageMemory.lastReturnToken === returnToken)) return undefined;
    let alive = true;
    listSetIds({ ...options, includeUnavailable: true }).then(ids => {
      if (!alive || !Array.isArray(ids)) return;
      const index = ids.indexOf(returnSetId);
      if (index >= 0) setJumpIndex({ index, token: returnToken });
      if (pageMemory) pageMemory.lastReturnToken = returnToken;
    }).catch(() => {});
    return () => { alive = false; };
  }, [returnSetId, returnToken, pageMemory, JSON.stringify(options)]);

  const { refreshIndex, refreshError } = useCosIndexAutoRefresh(reload);
  const [revealError, setRevealError] = useState('');
  const bySource = Boolean(personPage && sort.field === 'sourceOrder');
  const hasNumbers = bySource && orderInfo?.knownCount > 0;
  const sectionBoundary = hasNumbers && orderInfo.unknownCount > 0
    ? { index: orderInfo.knownCount, title: `未编号 ${orderInfo.unknownCount} 套` }
    : null;
  const liked = personPage && people.isLiked(entity.id, entity.liked);
  const changeSort = next => { setJumpIndex(null); setSort(next); };
  const changeSource = next => { setJumpIndex(null); setSequenceId(next); };
  const coserName = viewKind === 'cosers' ? entity?.name : '';
  const cards = useMemo(() => setCardItems(items, { coserName }), [items, coserName]);
  const { isAlbumFavorited, toggleAlbum, favoriteNotice } = useCosFavorites();

  const openSet = useCallback((card, navigateOptions) => {
    const optionsForSet = {
      sortBy: sort.field,
      sortDirection: sort.direction,
      ...(sort.field === 'sourceOrder' ? { sequenceId: sequenceId || orderInfo?.sequenceId || null, orderRevision: orderInfo?.revision || null } : {}),
      ...(viewKind === 'characters' && entity?.id ? { characterId: entity.id } : {}),
      ...(viewKind === 'cosers' && entity?.id ? { coserId: entity.id } : {}),
      ...(searchQuery ? { query: searchQuery } : {})
    };
    if (navigateOptions) onOpenSet?.(card.payload, optionsForSet, navigateOptions);
    else onOpenSet?.(card.payload, optionsForSet);
  }, [onOpenSet, sort.field, sort.direction, sequenceId, orderInfo, viewKind, entity, searchQuery]);

  const { selectedKey, setColumns, scrollRequest } = useGridSelection({
    items: cards,
    sectionIndex: sectionBoundary?.index,
    onOpen: (card) => openSet(card)
  });

  const title = entity?.name || '全部作品';
  const entrance = ENTRANCE[viewKind] || null;
  const crumbs = [
    { label: 'Cos 图库', clickable: true },
    ...(entrance ? [{ label: entrance.label, clickable: true }] : [])
  ];
  const handleCrumbClick = (index) => {
    if (index === 0) onNavigate?.({ kind: 'cos-home' });
    else if (index === 1 && entrance) onNavigate?.({ kind: entrance.kind });
  };

  const countText = loading && items.length === 0
    ? '读取中…'
    : `${Number(total).toLocaleString('zh-CN')} 套`;

  const controls = (
    <CosHeaderControls
      sortFields={personPage ? [] : SORT_FIELDS}
      sort={sort}
      onSortChange={changeSort}
      density={density}
      onDensityChange={setDensity}
      extra={personPage ? (
        <>
          <PersonSyncStatus problem={people.syncProblem} refresh={refreshIndex} />
          <div className="person-pin-action">
            <button className="icon-button person-like-toggle" type="button" disabled={people.busy}
              aria-label={liked ? '已置顶' : '置顶人物'} title={liked ? '已置顶（点击取消）' : '置顶人物'}
              aria-pressed={Boolean(liked)} onClick={() => people.toggle(entity.id, liked)}>
              <StarIcon />
            </button>
            {people.actionFailure?.id === entity.id ? <span role="status">{people.actionFailure.message}</span> : null}
          </div>
          <PersonSetSort fields={SORT_FIELDS} sort={sort} onSortChange={changeSort}
            orderInfo={orderInfo} sequenceId={sequenceId} onSourceChange={changeSource} />
        </>
      ) : null}
    />
  );

  const menuItems = (() => {
    const card = menu?.card;
    if (!card) return [];
    const entry = setFavoriteEntry(card.payload);
    const favorited = entry ? isAlbumFavorited(entry.path, entry.cosSetId) : false;
    const result = [
      { key: 'open', label: '打开', onSelect: () => openSet(card) },
      { key: 'new-tab', label: '在新标签页打开', onSelect: () => openSet(card, { newTab: true }) }
    ];
    if (entry) {
      result.push({
        key: 'favorite',
        label: favorited ? '取消收藏' : '添加到收藏',
        onSelect: () => toggleAlbum(entry)
      });
    }
    result.push({
      key: 'reveal',
      label: '在 Finder 中显示',
      onSelect: async () => {
        setRevealError('');
        try {
          const result = await showSetInFolder(card.payload.id, card.payload.locationId);
          if (!result?.success) setRevealError(result?.error || '无法在 Finder 中显示');
        } catch {
          setRevealError('无法在 Finder 中显示');
        }
      }
    });
    return result;
  })();

  return (
    <>
      <PageHeader
        variant={compactHeader ? 'compact' : 'inline'}
        crumbs={crumbs}
        title={title}
        count={countText}
        controls={controls}
        onCrumbClick={handleCrumbClick}
      />
      <div className="folder-body">
        {error ? <div className="folder-state error">{error}</div> : null}
        {!error && cards.length === 0 ? (
          <div className="folder-state">
            {loading ? '读取中…' : (searchQuery ? `没有找到「${searchQuery}」` : '还没有套图')}
          </div>
        ) : null}
        {cards.length > 0 ? (
          <ScrollMemoryContext.Provider key={scopeKey} value={listMemory}><VirtualGrid
            onColumnsChange={setColumns}
            items={cards}
            scrollToIndex={scrollRequest || jumpIndex}
            sectionBoundary={sectionBoundary}
            textHeight={hasNumbers ? 80 : 62}
            minItemWidth={minItemWidth}
            hasMore={hasMore && !error}
            loadingMore={loading}
            onLoadMore={loadMore}
            renderItem={(card, width, coverHeight) => {
              const entry = setFavoriteEntry(card.payload);
              return (
                <GridCard
                  key={card.key}
                  dataKey={card.key}
                  width={width}
                  coverHeight={coverHeight}
                  selected={selectedKey === card.key}
                  name={card.name}
                  meta={card.meta}
                  detail={hasNumbers && Number.isFinite(card.payload.sourceOrder)
                    ? `NO.${String(card.payload.sourceOrder).padStart(3, '0')}` : null}
                  badge={card.badge}
                  cover={<CosThumb mediaId={card.coverMediaId} />}
                  favorited={entry ? isAlbumFavorited(entry.path, entry.cosSetId) : false}
                  onToggleFavorite={entry ? () => toggleAlbum(entry) : undefined}
                  onClick={() => openSet(card)}
                  onContextMenu={(event) => setMenu({
                    point: { x: event.clientX, y: event.clientY },
                    card
                  })}
                />
              );
            }}
          /></ScrollMemoryContext.Provider>
        ) : null}
      </div>
      <StatusBar>{favoriteNotice || revealError || refreshError}</StatusBar>
      <Menu
        open={Boolean(menu)}
        point={menu?.point}
        label="套图菜单"
        items={menuItems}
        onClose={() => setMenu(null)}
      />
    </>
  );
}
