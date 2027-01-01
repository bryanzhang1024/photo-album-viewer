import React, { useCallback, useContext, useMemo, useRef, useState } from 'react';
import PageHeader from '../../shell/PageHeader';
import StatusBar from '../../shell/StatusBar';
import useBreakpoint from '../../hooks/useBreakpoint';
import CosThumb from '../../components/CosThumb';
import GridCard from '../../components/GridCard';
import VirtualGrid from '../../components/VirtualGrid';
import Menu from '../../components/Menu';
import { StarIcon } from '../../icons';
import PersonSyncStatus, { CharacterPinSyncStatus } from './PersonSyncStatus';
import { listSets, showSetInFolder, trashSet } from '../../data/cos';
import { confirmAction } from '../../data/dialog';
import { COS_PERSON_SET_TYPES, isCosPersonPage, normalizeCosPersonSetType } from '../../data/prefs';
import { setCardItems, setFavoriteEntry } from './cardItems';
import { buildCardEntityLinks, buildEntityMenuItems } from './entityLinks';
import useCosPagedList from './useCosPagedList';
import useGridSelection from './useGridSelection';
import useCosFavorites from './useCosFavorites';
import useCosLibrary from './useCosLibrary';
import { cosAncestors, cosLocationLabel } from '../../data/hierarchy';
import { cosListVariant } from '../../data/tabBrowsing';
import { RECENT_COS_OPTIONS } from '../../../common/cosFirstIntake';
import useWindowWidth from '../../hooks/useWindowWidth';
import { minWidthForDensity, useCosDensity, useCosHideSelfies, useCosSort } from './useCosPrefs';
import CosHeaderControls from './CosHeaderControls';
import { useDensityWheel } from '../../components/DensitySlider';
import './cos.css';
import usePersonLikes from './usePersonLikes';
import useCharacterPins from './useCharacterPins';
import useCosListMemory from './useCosListMemory';
import { PagePreferencesContext, ScrollMemoryContext } from '../../hooks/useScrollMemory';
import { loadMediaThumbnail, peekMediaThumbnail } from '../../data/cos';

const SORT_FIELDS = [
  { key: 'intakeAt', label: '入库时间' },
  { key: 'mediaDate', label: '作品时间' },
  { key: 'name', label: '名称' },
  { key: 'imageCount', label: '图片' },
  { key: 'lastModified', label: '修改日期' }
];

/** 全部作品与各分类共用的套图列表。 */
export default function CosSetListPage({
  viewKind = 'all', recentOnly = false, fromOtherWorks = false, entity, onOpenSet, onOpenEntity, onNavigate,
  searchQuery = '', onSearchAllWorks
}) {
  const breakpoint = useBreakpoint();
  const compactHeader = breakpoint === 'medium' || breakpoint === 'small';
  const [menu, setMenu] = useState(null);

  const personPage = isCosPersonPage(viewKind, entity?.id);
  const preferences = useContext(PagePreferencesContext);
  const [selectedType, setSelectedType] = useState(null);
  const type = personPage ? normalizeCosPersonSetType(preferences
    ? preferences.type : selectedType?.entityId === entity.id ? selectedType.type : '') : '';
  const changeType = (next) => {
    if (next === type) return;
    window.dispatchEvent(new Event('pav:capture-scroll'));
    if (preferences) {
      preferences.type = next;
      preferences.onChange();
    }
    setSelectedType({ entityId: entity.id, type: next });
  };
  const characterPage = viewKind === 'characters' && Boolean(entity?.id);
  const legacyPageKey = personPage ? `sets:cosers:coser:${entity.name}` : null;
  const [sort, setSort] = useCosSort(
    `sets:${viewKind}:${entity?.id || 'all'}`, personPage ? 'intakeAt' : 'name', legacyPageKey
  );
  const people = usePersonLikes(personPage);
  const characterPins = useCharacterPins(characterPage);
  const [density, setDensity] = useCosDensity();
  const [hideSelfies, setHideSelfies] = useCosHideSelfies();
  const windowWidth = useWindowWidth();
  const minItemWidth = minWidthForDensity(density, windowWidth);
  const onDensityWheel = useDensityWheel(density, setDensity);
  const options = useMemo(() => ({
    ...(recentOnly ? RECENT_COS_OPTIONS : { sortBy: sort.field, sortDirection: sort.direction }),
    ...(viewKind === 'characters' && entity?.id ? { characterId: entity.id } : {}),
    ...(viewKind === 'cosers' && entity?.id ? { coserId: entity.id } : {}),
    ...(viewKind === 'works' ? { workId: entity?.id ?? null } : {}),
    ...(viewKind === 'styles' ? { styleId: entity?.id ?? null } : {}),
    ...(type ? { type } : {}),
    ...(hideSelfies ? { hideSelfies: true } : {}),
    ...(searchQuery ? { query: searchQuery } : {})
  }), [recentOnly, sort.field, sort.direction, viewKind, entity?.id, type, hideSelfies, searchQuery]);
  const scopeKey = cosListVariant(options);
  const listMemory = useCosListMemory(scopeKey);

  const onIdlePrefetch = useCallback((slice, maxEdge) => {
    let cancelled = false;
    for (const card of slice) {
      const mediaId = card.coverMediaId;
      if (!mediaId || peekMediaThumbnail(mediaId, maxEdge)) continue;
      loadMediaThumbnail(mediaId, () => !cancelled, undefined, maxEdge, 1).catch(() => {});
    }
    return () => { cancelled = true; };
  }, []);

  const { items, total, loading, error, loadMore, reload, hasMore } = useCosPagedList(listSets, options, listMemory);
  const library = useCosLibrary({
    reload, hasContent: items.length > 0, loading, listError: error, includeCharacters: false,
    emptyAction: <>
      {hideSelfies ? <button type="button" className="btn-primary" onClick={() => setHideSelfies(false)}>显示自拍</button> : null}
      {recentOnly && searchQuery && onSearchAllWorks
        ? <button type="button" className="btn-primary" onClick={onSearchAllWorks}>在全部作品中搜索</button> : null}
    </>,
    noResults: searchQuery ? `没有找到「${searchQuery}」`
      : hideSelfies ? '此处仅有已隐藏的自拍' : recentOnly ? '暂无添加记录' : '还没有套图'
  });
  const [revealError, setRevealError] = useState('');
  const [trashNotice, setTrashNotice] = useState('');
  const [trashing, setTrashing] = useState(false);
  const trashInProgress = useRef(false);
  const requestTrashSet = useCallback(async (card) => {
    if (trashInProgress.current) return;
    trashInProgress.current = true;
    setTrashing(true);
    setTrashNotice('');
    const { id, locationId, displayName } = card.payload;
    try {
      if (!await confirmAction(
        `将套图「${displayName || card.name}」移到废纸篓？以后不会自动补回，配对视频不动。`,
        { confirmLabel: '移到废纸篓' }
      )) return;
      const result = await trashSet(id, locationId);
      if (!result?.success) {
        setTrashNotice(result?.error || '无法将套图移到废纸篓');
        return;
      }
      reload(result);
      setTrashNotice(result.warning || '套图已移到废纸篓');
    } catch {
      setTrashNotice('无法将套图移到废纸篓');
    } finally {
      trashInProgress.current = false;
      setTrashing(false);
    }
  }, [reload]);
  const liked = personPage && people.isLiked(entity.id, entity.liked);
  const pinned = characterPage && characterPins.isPinned(entity.id);
  const coserName = viewKind === 'cosers' ? entity?.name : '';
  const cards = useMemo(() => setCardItems(items, { coserName }), [items, coserName]);
  const { isAlbumFavorited, toggleAlbum, favoriteNotice } = useCosFavorites();

  const openSet = useCallback((card, navigateOptions) => {
    if (navigateOptions) onOpenSet?.(card.payload, options, navigateOptions);
    else onOpenSet?.(card.payload, options);
  }, [onOpenSet, options]);

  const { selectedKey, setColumns, scrollRequest } = useGridSelection({
    items: cards,
    scopeKey: JSON.stringify(options),
    enabled: !menu && !library.dialog && !trashing,
    onTrash: requestTrashSet,
    onOpen: (card) => openSet(card)
  });

  const ancestors = cosAncestors({ kind: 'cos-sets', viewKind, fromOtherWorks });
  const crumbs = ancestors.map(parent => ({ label: cosLocationLabel(parent), clickable: true }));
  const countText = cards.length ? `${Number(total).toLocaleString('zh-CN')} 套` : null;

  const controls = (
    <CosHeaderControls
      sortFields={SORT_FIELDS}
      sort={recentOnly ? null : sort}
      onSortChange={setSort}
      density={density}
      onDensityChange={setDensity}
      extra={
        <>
          {library.control}
          <button type="button" className="text-button cos-selfies-toggle" aria-pressed={hideSelfies}
            onClick={() => setHideSelfies(!hideSelfies)}>隐藏自拍</button>
          {viewKind === 'all' ? <button type="button" className="text-button cos-recent-toggle"
            aria-pressed={recentOnly} title="只看最近确认入库的最多 200 套，最新优先"
            onClick={() => onNavigate?.({ kind: 'cos-sets', viewKind: 'all', ...(recentOnly ? {} : { recentOnly: true }) })}>最近添加</button> : null}
          {personPage ? <>
            <div className="cos-person-filter" role="group" aria-label="套图类型">
              {['', ...COS_PERSON_SET_TYPES].map(value => (
                <button key={value} type="button" aria-pressed={type === value} onClick={() => changeType(value)}>
                  {value || '全部'}
                </button>
              ))}
            </div>
            <PersonSyncStatus problem={people.syncProblem} refresh={people.retry} />
            <div className="person-pin-action">
              <button className="icon-button person-like-toggle" type="button" disabled={people.busy}
                aria-label={liked ? '已置顶' : '置顶人物'} title={liked ? '已置顶（点击取消）' : '置顶人物'}
                aria-pressed={Boolean(liked)} onClick={() => people.toggle(entity.id, liked)}>
                <StarIcon />
              </button>
              {people.actionFailure?.id === entity.id ? <span role="status">{people.actionFailure.message}</span> : null}
            </div>
          </> : null}
          {characterPage ? <>
            <CharacterPinSyncStatus problem={characterPins.syncProblem} refresh={characterPins.retry} />
            <div className="person-pin-action">
              <button className="icon-button person-like-toggle" type="button" disabled={characterPins.busy}
                aria-label={pinned ? '已置顶' : '置顶角色'} title={pinned ? '已置顶（点击取消）' : '置顶角色'}
                aria-pressed={Boolean(pinned)} onClick={() => characterPins.toggle(entity.id, pinned)}>
                <StarIcon />
              </button>
              {characterPins.actionFailure?.id === entity.id ? <span role="status">{characterPins.actionFailure.message}</span> : null}
            </div>
          </> : null}
        </>
      }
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
    const entityItems = buildEntityMenuItems(card.payload, { currentEntityId: entity?.id || null, onOpenEntity });
    if (entityItems.length) result.push(...entityItems);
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
    result.push({
      key: 'trash',
      label: '移到废纸篓…',
      danger: true,
      disabled: trashing,
      onSelect: () => requestTrashSet(card)
    });
    return result;
  })();

  return (
    <>
      <PageHeader
        variant={compactHeader ? 'compact' : 'inline'}
        crumbs={crumbs}
        title={cosLocationLabel({ kind: 'cos-sets', entity })}
        count={countText}
        controls={controls}
        onCrumbClick={index => onNavigate?.(ancestors[index])}
      />
      <div className="folder-body">
        {library.emptyState}
        {cards.length > 0 ? (
          <ScrollMemoryContext.Provider key={scopeKey} value={listMemory}><VirtualGrid
            onColumnsChange={setColumns}
            onWheel={onDensityWheel}
            items={cards}
            onIdlePrefetch={onIdlePrefetch}
            scrollToIndex={scrollRequest}
            textHeight={62}
            minItemWidth={minItemWidth}
            hasMore={hasMore && !error}
            loadingMore={loading}
            onLoadMore={loadMore}
            renderItem={(card, width, coverHeight, _index, thumbOptions) => {
              const entry = setFavoriteEntry(card.payload);
              const entityLinks = onOpenEntity
                ? buildCardEntityLinks(card.payload, { viewKind, currentEntityId: entity?.id || null })
                : [];
              const metaNode = entityLinks.length ? (
                <span className="cos-card-meta-links">
                  {entityLinks.map((link, index) => (
                    <React.Fragment key={`${link.viewKind}:${link.entity.id}`}>
                      {index > 0 ? <span className="cos-meta-sep">·</span> : null}
                      <button
                        type="button"
                        className="cos-entity-link"
                        title={link.viewKind === 'cosers'
                          ? `查看「${link.entity.name}」的全部作品`
                          : `查看角色「${link.entity.name}」的全部作品`}
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          event.stopPropagation();
                          onOpenEntity(link.viewKind, link.entity, { newTab: event.metaKey || event.ctrlKey });
                        }}
                        onAuxClick={(event) => {
                          if (event.button !== 1) return;
                          event.preventDefault();
                          event.stopPropagation();
                          onOpenEntity(link.viewKind, link.entity, { newTab: true });
                        }}
                      >
                        {link.entity.name}
                      </button>
                    </React.Fragment>
                  ))}
                  {Number.isFinite(card.payload.imageCount) ? (
                    <>
                      <span className="cos-meta-sep">·</span>
                      <span>{card.payload.imageCount} 张</span>
                    </>
                  ) : null}
                </span>
              ) : card.meta;
              return (
                <GridCard
                  key={card.key}
                  dataKey={card.key}
                  width={width}
                  coverHeight={coverHeight}
                  selected={selectedKey === card.key}
                  name={card.name}
                  meta={metaNode}
                  badge={card.badge}
                  cover={<CosThumb mediaId={card.coverMediaId} deferRequest={recentOnly} maxEdge={thumbOptions?.maxEdge} priority={thumbOptions?.priority} fastScrolling={thumbOptions?.fastScrolling} />}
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
      {library.dialog}
      <StatusBar>{trashNotice || favoriteNotice || revealError}</StatusBar>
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
