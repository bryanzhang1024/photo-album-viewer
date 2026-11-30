import React, { useCallback, useMemo, useState, useContext, useEffect } from 'react';
import PageHeader from '../../shell/PageHeader';
import useBreakpoint from '../../hooks/useBreakpoint';
import StatusBar from '../../shell/StatusBar';
import CosThumb from '../../components/CosThumb';
import GridCard from '../../components/GridCard';
import VirtualGrid from '../../components/VirtualGrid';
import Menu from '../../components/Menu';
import { SettingsIcon, HeartIcon } from '../../icons';
import { invoke, CHANNELS } from '../../data/ipc';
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

import { statusHint } from '../../data/shortcuts';

const STATUS_HINTS = statusHint('cosSearch');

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
  const [sort, setSort] = useCosSort(`sets:${viewKind}:${entity?.id || 'all'}`, personPage ? 'sourceOrder' : 'name', personPage ? `sets:cosers:coser:${entity.name}` : null, pageMemory);
  const [sequenceId, setSequenceId] = useCosSource(entity?.id || 'all', pageMemory);
  const people = usePersonLikes();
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

  useCosIndexAutoRefresh(reload);
  const coserName = viewKind === 'cosers' ? entity?.name : '';
  const cards = useMemo(() => setCardItems(items, { coserName }), [items, coserName]);
  const { isAlbumFavorited, toggleAlbum } = useCosFavorites();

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

  const [selectedKey] = useGridSelection({
    items: cards,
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
      sortFields={personPage ? [{ key: 'sourceOrder', label: '套图顺序' }, ...SORT_FIELDS] : SORT_FIELDS}
      sort={sort}
      onSortChange={next => { setJumpIndex(null); setSort(next); }}
      density={density}
      onDensityChange={setDensity}
      extra={(<>
        {personPage ? <button className={`icon-button person-like-toggle${people.isLiked(entity.id, entity.liked) ? ' favorited' : ''}`} type="button" disabled={people.busy} aria-label={people.isLiked(entity.id, entity.liked) ? '取消喜欢人物' : '喜欢人物'} aria-pressed={people.isLiked(entity.id, entity.liked)} title={people.isLiked(entity.id, entity.liked) ? '取消喜欢人物' : '喜欢人物并置顶'} onClick={() => people.toggle(entity.id, people.isLiked(entity.id, entity.liked))}><HeartIcon /></button> : null}
        {personPage && sort.field === 'sourceOrder' ? <select className="ctrl-select cos-source-select" aria-label="编号来源" value={sequenceId || orderInfo?.sequenceId || ''} onChange={e => { setJumpIndex(null); setSequenceId(e.target.value); }}>
          {orderInfo?.sources?.length ? orderInfo.sources.map(source => <option key={source.id} value={source.id}>{source.label} · {source.count} 套</option>) : <option value="">暂无可核对来源</option>}
        </select> : null}
        <button className="icon-button" type="button" aria-label="设置"
          onClick={() => invoke(CHANNELS.OPEN_SETTINGS_WINDOW).catch(() => {})}>
          <SettingsIcon />
        </button>
      </>)}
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
      onSelect: () => showSetInFolder(card.payload.id).catch(() => {})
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
      {personPage && sort.field === 'sourceOrder' ? <div className="cos-order-info">
        <span>按来源编号，非首发日期 · {sort.direction === 'desc' ? '新到旧（编号降序）' : '旧到新（编号升序）'} · 已核对 {orderInfo?.knownCount ?? 0} 套</span>
        {orderInfo?.unknownCount > 0 ? <button type="button" onClick={() => setJumpIndex({ index: orderInfo.knownCount, token: Date.now() })}>本来源顺序未知 {orderInfo.unknownCount} 套 ↓</button> : null}
        {orderInfo?.error ? <span role="alert">{orderInfo.error}</span> : null}
      </div> : null}
      {people.error ? <div className="cos-order-info" role="alert">{people.error}</div> : null}
      <div className="folder-body">
        {error ? <div className="folder-state error">{error}</div> : null}
        {!error && cards.length === 0 ? (
          <div className="folder-state">
            {loading ? '读取中…' : (searchQuery ? `没有找到「${searchQuery}」` : '还没有套图')}
          </div>
        ) : null}
        {cards.length > 0 ? (
          <ScrollMemoryContext.Provider key={scopeKey} value={listMemory}><VirtualGrid
            items={cards}
            scrollToIndex={jumpIndex}
            sectionBoundary={sort.field === 'sourceOrder' && orderInfo ? { index: orderInfo.knownCount, title: `本来源顺序未知 ${orderInfo.unknownCount} 套 · 全来源未知 ${orderInfo.globalUnknownCount} 套` } : null}
            textHeight={sort.field === 'sourceOrder' ? 80 : 62}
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
                  detail={sort.field === 'sourceOrder' ? (!Number.isFinite(card.payload.sourceOrder) ? (card.payload.hasOtherSourceOrder ? '其他来源已知 · 本来源未知' : '顺序未知') : `NO.${String(card.payload.sourceOrder).padStart(3, '0')} · 来源编号`) : null}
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
      <StatusBar left={countText} right={STATUS_HINTS} />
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
