import React, { useCallback, useMemo, useState, useContext } from 'react';
import PageHeader from '../../shell/PageHeader';
import useBreakpoint from '../../hooks/useBreakpoint';
import CosThumb from '../../components/CosThumb';
import GridCard from '../../components/GridCard';
import VirtualGrid from '../../components/VirtualGrid';
import Menu from '../../components/Menu';
import PersonSyncStatus, { CharacterPinSyncStatus } from './PersonSyncStatus';
import { listCharacters, listCosers, listWorks, listStyles } from '../../data/cos';
import { entityCardItems } from './cardItems';
import useCosPagedList from './useCosPagedList';
import useGridSelection from './useGridSelection';
import useCosLibrary from './useCosLibrary';
import { cosLocationLabel } from '../../data/hierarchy';
import useWindowWidth from '../../hooks/useWindowWidth';
import { COS_CHARACTER_SORT_FIELDS, minWidthForDensity, useCosDensity, useCosSort } from './useCosPrefs';
import CosHeaderControls from './CosHeaderControls';
import { useDensityWheel } from '../../components/DensitySlider';
import './cos.css';
import usePersonLikes from './usePersonLikes';
import useCharacterPins from './useCharacterPins';
import useCosListMemory from './useCosListMemory';
import { PagePreferencesContext, ScrollMemoryContext } from '../../hooks/useScrollMemory';

const FETCHERS = {
  characters: listCharacters,
  cosers: (options) => listCosers({ ...options, groupSingletons: true }),
  works: (options) => listWorks({ ...options, groupSingletons: true }),
  'other-works': (options) => listWorks({ ...options, singletonWorksOnly: true }),
  styles: listStyles
};

const COUNT_UNITS = { characters: '个角色', cosers: '个署名', works: '部原作', 'other-works': '部原作', styles: '种风格' };

/** Cos 实体总览：与套图列表共用页头与键盘操作。 */
export default function CosEntityPage({ kind, onOpenEntity, onNavigate, searchQuery = '', onSearchAllWorks }) {
  const breakpoint = useBreakpoint();
  const compactHeader = breakpoint === 'medium' || breakpoint === 'small';
  const [menu, setMenu] = useState(null);
  const preferences = useContext(PagePreferencesContext);
  const [likedOnly, setLikedOnly] = useState(() => Boolean(preferences?.likedOnly));
  const changeFilter = (next) => {
    if (next === likedOnly) return;
    window.dispatchEvent(new Event('pav:capture-scroll'));
    setLikedOnly(next);
    if (preferences) {
      preferences.likedOnly = next;
      preferences.onChange();
    }
  };
  const coserPage = kind === 'cosers';
  const people = usePersonLikes(coserPage);
  const characterPage = kind === 'characters';
  const defaultSortField = characterPage || coserPage ? 'name' : 'setCount';
  const [sort, setSort] = useCosSort(`entities:${kind}`, defaultSortField);
  const changeSort = (next) => {
    if (next.field === sort.field && next.direction === sort.direction) return;
    window.dispatchEvent(new Event('pav:capture-scroll'));
    setSort(next);
  };
  const characterPins = useCharacterPins(characterPage);
  const [characterPinnedOnly, setCharacterPinnedOnly] = useState(() => preferences?.characterPinnedOnly === true);
  const changeCharacterFilter = (next) => {
    if (next === characterPinnedOnly) return;
    window.dispatchEvent(new Event('pav:capture-scroll'));
    setCharacterPinnedOnly(next);
    if (preferences) {
      preferences.characterPinnedOnly = next;
      preferences.onChange();
    }
  };
  const defaultSort = sort.field === 'name' && sort.direction === 'asc';
  const peopleScope = `people:${coserPage && likedOnly}`;
  let scopeKey = `${kind}:${sort.field}:${sort.direction}`;
  if (coserPage) {
    scopeKey = defaultSort ? peopleScope : `${peopleScope}:${sort.field}:${sort.direction}`;
  } else if (characterPage) {
    scopeKey = defaultSort
      ? (characterPinnedOnly ? 'characters:pinned' : 'people:false')
      : `characters:${characterPinnedOnly ? 'pinned' : 'all'}:${sort.field}:${sort.direction}`;
  }
  const listMemory = useCosListMemory(scopeKey);
  const [density, setDensity] = useCosDensity();
  const windowWidth = useWindowWidth();
  const minItemWidth = minWidthForDensity(density, windowWidth);
  const onDensityWheel = useDensityWheel(density, setDensity);

  const fetcher = FETCHERS[kind] || listCharacters;
  const options = {
    sortBy: sort.field,
    sortDirection: sort.direction,
    ...(coserPage ? { likedOnly } : {}),
    ...(characterPage ? { pinnedOnly: characterPinnedOnly } : {})
  };
  if (searchQuery) options.query = searchQuery;
  const { metadata, items, total, loading, error, loadMore, reload, hasMore } = useCosPagedList(fetcher, options, listMemory);
  const firstPinReadFailed = Boolean(characterPins.syncProblem.personal && !characterPins.loaded);
  const showPinnedOnly = characterPage && characterPinnedOnly;
  let noResults = searchQuery ? `没有找到「${searchQuery}」` : likedOnly ? '还没有置顶人物' : '还没有内容';
  let emptyAction = null;
  if (showPinnedOnly) {
    const searchAll = searchQuery && !firstPinReadFailed;
    noResults = firstPinReadFailed ? '无法读取角色置顶'
      : searchAll ? `已置顶角色中没有找到「${searchQuery}」` : '还没有置顶角色';
    emptyAction = <button type="button" className="btn-primary" onClick={() => changeCharacterFilter(false)}>
      {searchAll ? '在全部角色中搜索' : '查看全部角色'}
    </button>;
  }
  const library = useCosLibrary({
    reload, hasContent: items.length > 0, loading, listError: error, noResults, emptyAction,
    includePeople: kind === 'cosers', includeCharacters: characterPage
  });
  const pinActions = characterPage ? characterPins : people;
  const isPinned = card => characterPage ? characterPins.isPinned(card.key, card.payload.pinned)
    : people.isLiked(card.key, card.payload.liked);
  const pinLabel = characterPage ? '置顶角色' : '置顶人物';
  const canPin = card => characterPage
    || (kind === 'cosers' && !['coser:__singletons__', 'coser:__unknown__'].includes(card.key));
  const cards = useMemo(() => entityCardItems(items), [items]);

  const openEntity = useCallback((card, navigateOptions) => {
    if (navigateOptions) onOpenEntity?.(card.payload, navigateOptions);
    else onOpenEntity?.(card.payload);
  }, [onOpenEntity]);

  const { selectedKey, setColumns, scrollRequest } = useGridSelection({
    items: cards,
    scopeKey: JSON.stringify(options),
    onOpen: (card) => openEntity(card)
  });

  const title = cosLocationLabel({ kind: `cos-${kind}` });
  const countText = cards.length ? `${Number(total).toLocaleString('zh-CN')} ${COUNT_UNITS[kind]}` : null;

  const pinnedCount = !firstPinReadFailed && (characterPins.loaded || typeof metadata?.pinnedCount === 'number')
    ? metadata?.pinnedCount ?? characterPins.count ?? 0 : null;
  const controls = (
    <>
    {kind === 'cosers' ? <div className="cos-person-filter" aria-label="人物筛选">
      <button type="button" aria-pressed={!likedOnly} onClick={() => changeFilter(false)}>全部</button>
      <button type="button" aria-pressed={likedOnly} onClick={() => changeFilter(true)}>已置顶 {metadata?.likedCount ?? people.count ?? 0}</button>
    </div> : null}
    {characterPage ? <div className="cos-person-filter" aria-label="角色筛选">
      <button type="button" aria-pressed={!characterPinnedOnly} onClick={() => changeCharacterFilter(false)}>全部</button>
      <button type="button" aria-pressed={characterPinnedOnly} onClick={() => changeCharacterFilter(true)}>
        {pinnedCount === null ? '已置顶' : `已置顶 ${pinnedCount}`}
      </button>
    </div> : null}
    <CosHeaderControls
      sortFields={COS_CHARACTER_SORT_FIELDS}
      sort={sort}
      onSortChange={changeSort}
      density={density}
      onDensityChange={setDensity}
      extra={<>
        {searchQuery && onSearchAllWorks ? <button type="button" className="text-button"
          onClick={onSearchAllWorks}>在全部作品中搜索</button> : null}
        {library.control}
        {kind === 'cosers' ? <PersonSyncStatus problem={people.syncProblem} refresh={people.retry} /> : null}
        {characterPage ? <CharacterPinSyncStatus problem={characterPins.syncProblem} refresh={characterPins.retry} /> : null}
      </>}
    />
    </>
  );

  const menuItems = (() => {
    const card = menu?.card;
    if (!card) return [];
    return [
      { key: 'open', label: '打开', onSelect: () => openEntity(card) },
      { key: 'new-tab', label: '在新标签页打开', onSelect: () => openEntity(card, { newTab: true }) },
      ...(canPin(card) ? [{
        key: 'like', label: isPinned(card) ? '取消置顶' : pinLabel,
        onSelect: () => pinActions.toggle(card.key, isPinned(card))
      }] : [])
    ];
  })();

  return (
    <>
      <PageHeader
        variant={compactHeader ? 'compact' : 'inline'}
        title={title}
        crumbs={kind === 'other-works' ? [{ label: '按原作', clickable: true }] : []}
        onCrumbClick={onNavigate}
        count={countText}
        controls={controls}
      />
      <div className="folder-body">
        {library.emptyState}
        {cards.length > 0 ? (
          <ScrollMemoryContext.Provider key={scopeKey} value={listMemory}><VirtualGrid
            onColumnsChange={setColumns}
            onWheel={onDensityWheel}
            scrollToIndex={scrollRequest}
            items={cards}
            preservePositionScope={scopeKey}
            minItemWidth={minItemWidth}
            hasMore={hasMore && !error}
            loadingMore={loading}
            onLoadMore={loadMore}
            renderItem={(card, width, coverHeight, _index, thumbOptions) => (
              <GridCard
                key={card.key}
                dataKey={card.key}
                width={width}
                coverHeight={coverHeight}
                selected={selectedKey === card.key}
                personLike={kind === 'cosers' || characterPage}
                favoriteDisabled={pinActions.busy}
                actionFeedback={pinActions.actionFailure?.id === card.key ? pinActions.actionFailure.message : null}
                favorited={isPinned(card)}
                favoriteLabel={isPinned(card) ? '已置顶' : pinLabel}
                onToggleFavorite={canPin(card) ? () => pinActions.toggle(card.key, isPinned(card)) : undefined}
                name={card.name}
                meta={card.meta}
                cover={<CosThumb mediaId={card.coverMediaId} maxEdge={thumbOptions?.maxEdge} priority={thumbOptions?.priority} fastScrolling={thumbOptions?.fastScrolling} />}
                onClick={() => openEntity(card)}
                onContextMenu={(event) => setMenu({
                  point: { x: event.clientX, y: event.clientY },
                  card
                })}
              />
            )}
          /></ScrollMemoryContext.Provider>
        ) : null}
      </div>
      {library.dialog}
      <Menu
        open={Boolean(menu)}
        point={menu?.point}
        label={`${title}菜单`}
        items={menuItems}
        onClose={() => setMenu(null)}
      />
    </>
  );
}
