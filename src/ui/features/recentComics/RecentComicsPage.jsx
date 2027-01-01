import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import PageHeader from '../../shell/PageHeader';
import Menu from '../../components/Menu';
import Thumb from '../../components/Thumb';
import GridCard from '../../components/GridCard';
import VirtualGrid from '../../components/VirtualGrid';
import { FolderIcon, GridIcon, PlusIcon, RefreshIcon } from '../../icons';
import { useUILayer } from '../../hooks/useUILayers';
import { PagePreferencesContext } from '../../hooks/useScrollMemory';
import { getRecentComics, refreshRecentComics, removeRecentComicsRange, saveRecentComicsRange, saveRecentComicsRanges, subscribeRecentComics } from '../../data/recentComics';
import { selectDirectory, listSourceRoots, saveSourceRoot } from '../../data/sources';
import { getPortableRelativePath } from '../../../common/path-codec';
import { revealInFinder } from '../../data/files';
import { comicMeta } from '../../components/cardModel';
import './recentComics.css';

function rangeLocation(range) { return range.relativePath ? `${range.label || '来源'} / ${range.relativePath}` : (range.label || '来源根'); }

function ManageDialog({ ranges, onClose, onAdd, onSave, onRemove, onRelocate }) {
  const isTop = useUILayer('dialog', { active: true, onClose });
  const [drafts, setDrafts] = useState(() => ranges.map(range => ({ ...range })));
  useEffect(() => { const close = document.querySelector('.recent-comics-dialog .icon-button'); close?.focus(); }, []);
  const update = (rangeId, patch) => setDrafts(previous => previous.map(range => range.rangeId === rangeId ? { ...range, ...patch } : range));
  return (
    <div className="recent-comics-dialog-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget && isTop()) onClose(); }}>
      <section className="recent-comics-dialog" role="dialog" aria-modal="true" aria-labelledby="recent-comics-dialog-title">
        <header><div><h2 id="recent-comics-dialog-title">管理关注范围</h2><p>选择要纳入最近漫画的目录与识别方式。</p></div><button type="button" className="icon-button" aria-label="关闭" onClick={onClose}>×</button></header>
        <div className="recent-comics-range-list">
          {drafts.length === 0 ? <p className="recent-comics-dialog-empty">还没有关注范围。</p> : drafts.map(range => (
            <div className="recent-comics-range" key={range.rangeId}>
              <div className="recent-comics-range-head"><div><strong>{range.label}</strong><span>{rangeLocation(range)}</span></div><span className={`recent-comics-status ${range.status === 'offline' ? 'offline' : ''}`}>{range.status === 'offline' ? '离线' : range.status === 'online' ? '在线' : '等待扫描'}</span></div>
              <div className="recent-comics-range-options">
                <label>识别方式<select value={range.recognitionMode || 'standard'} onChange={event => update(range.rangeId, { recognitionMode: event.target.value })}><option value="standard">标准（专用漫画目录）</option><option value="strict">严格（如「下载」混合目录）</option></select></label>
                <label className="recent-comics-switch"><input type="checkbox" checked={Boolean(range.includeLoosePages)} onChange={event => update(range.rangeId, { includeLoosePages: event.target.checked })} /><span>收录散页</span></label>
                <label className="recent-comics-switch"><input type="checkbox" checked={Boolean(range.groupByFirstLevel)} onChange={event => update(range.rangeId, { groupByFirstLevel: event.target.checked })} /><span>按一级目录标画师</span></label>
              </div>
              <div className="recent-comics-range-actions"><button type="button" className="text-button" onClick={async () => { const updated = await onRelocate(range); if (updated) update(range.rangeId, updated); }}>重新定位</button><button type="button" className="text-button danger" onClick={() => { setDrafts(previous => previous.filter(item => item.rangeId !== range.rangeId)); onRemove(range.rangeId); }}>移除</button></div>
            </div>
          ))}
        </div>
        <footer><button type="button" className="btn-secondary" onClick={async () => { const range = await onAdd(); if (range) setDrafts(previous => previous.some(item => item.rangeId === range.rangeId) ? previous.map(item => item.rangeId === range.rangeId ? { ...item, ...range } : item) : [...previous, range]); }}><PlusIcon /> 添加关注范围</button><span /><button type="button" className="btn-primary" onClick={() => onSave(drafts)}>完成</button></footer>
      </section>
    </div>
  );
}

export default function RecentComicsPage({ searchQuery = '', onOpenComic, onOpenInNewTab, onPin }) {
  const preferences = useContext(PagePreferencesContext);
  const [data, setData] = useState(null);
  const [managing, setManaging] = useState(false);
  const [menu, setMenu] = useState(null);
  const [mode, setModeState] = useState(preferences?.recentComicsMode || 'recent');
  const [rangeId, setRangeState] = useState(preferences?.recentComicsRangeId || null);
  const [loadingMore, setLoadingMore] = useState(false);
  const requestId = useRef(0);
  const indexVersion = useRef(null);
  const setPreference = (key, value) => { if (preferences) { preferences[key] = value; preferences.onChange?.(); } };
  const setMode = next => { setModeState(next); setPreference('recentComicsMode', next); };
  const setRangeId = next => { setRangeState(next); setPreference('recentComicsRangeId', next); };
  const load = useCallback((offset = 0, append = false) => {
    const id = ++requestId.current;
    if (!append) setLoadingMore(false);
    return getRecentComics({ mode, rangeId, search: searchQuery, offset, limit: 80, indexVersion: append ? indexVersion.current : undefined }).then(result => {
      if (id !== requestId.current) return result;
      setData(previous => append && previous?.indexVersion === result.indexVersion
        ? { ...result, items: [...previous.items, ...result.items] } : result);
      indexVersion.current = result.indexVersion;
      return result;
    }).catch(() => { if (id === requestId.current) setData({ items: [], ranges: [], total: 0, unreadCount: 0, error: true }); });
  }, [mode, rangeId, searchQuery]);
  useEffect(() => { let active = true; load().then(result => { if (active && result?.ranges?.length && result.ranges.some(range => range.status === 'pending') && !result.refreshing) void refreshRecentComics(); }); const off = subscribeRecentComics(snapshot => { if (snapshot?.indexVersion === indexVersion.current) return; load(); }); return () => { active = false; off(); }; }, [load]);
  const focusedRefresh = useCallback(() => { void refreshRecentComics().then(() => load()); }, [load]);
  useEffect(() => { const onRefresh = () => focusedRefresh(); window.addEventListener('pav:refresh', onRefresh); return () => window.removeEventListener('pav:refresh', onRefresh); }, [focusedRefresh]);
  const addRange = async () => { const rootPath = await selectDirectory(); if (!rootPath) return null; const sources = await listSourceRoots(); let source = sources.find(candidate => getPortableRelativePath(candidate.rootPath, rootPath) !== null); if (!source) source = await saveSourceRoot(rootPath); const relativePath = getPortableRelativePath(source.rootPath, rootPath); const saved = await saveRecentComicsRange({ location: { sourceId: source.sourceId, relativePath, sourceGeneration: source.sourceGeneration }, recognitionMode: 'standard' }); setManaging(true); load(); return saved; };
  const saveDrafts = async drafts => { await saveRecentComicsRanges(drafts); setManaging(false); load(); };
  const relocateRange = async range => { const rootPath = await selectDirectory(); if (!rootPath) return; const sources = await listSourceRoots(); let source = sources.find(candidate => getPortableRelativePath(candidate.rootPath, rootPath) !== null); if (!source) source = await saveSourceRoot(rootPath); const relativePath = getPortableRelativePath(source.rootPath, rootPath); const updated = await saveRecentComicsRange({ ...range, location: { sourceId: source.sourceId, relativePath, sourceGeneration: source.sourceGeneration } }); setManaging(true); load(); return updated; };
  const removeRange = async removedRangeId => { await removeRecentComicsRange(removedRangeId); if (rangeId === removedRangeId) setRangeId(null); load(); };
  const items = data?.items || []; const ranges = data?.ranges || [];
  const menuItems = menu ? [
    { key: 'open', label: '打开', disabled: menu.item.available === false, onSelect: () => onOpenComic?.(menu.item) },
    { key: 'new-tab', label: '在新标签页打开', disabled: menu.item.available === false, onSelect: () => onOpenInNewTab?.(menu.item) },
    { key: 'pin', label: '固定为常驻标签', disabled: menu.item.available === false, onSelect: () => onPin?.(menu.item) },
    { key: 'finder', label: '在 Finder 中显示', disabled: menu.item.available === false, onSelect: () => revealInFinder(menu.item.cover?.absolutePath || '').catch(() => {}) }
  ] : [];
  const count = data?.refreshing ? '正在更新…' : `${data?.unreadCount || 0} 本未翻过 · 共 ${data?.total || 0} 本`;
  const emptyMessage = searchQuery ? `没有找到「${searchQuery}」` : mode === 'unread' ? '暂时没有未翻过的漫画，可切到「全部存货」翻看旧作' : '这个筛选下暂时没有漫画';
  return <section className="recent-comics-page" aria-label="最近漫画">
    <PageHeader title="最近漫画" count={data ? count : '正在更新…'} controls={<button type="button" className="text-button" onClick={() => setManaging(true)}>{ranges.length ? '管理关注范围' : <><PlusIcon /> 添加关注范围</>}</button>} />
    {managing ? <ManageDialog ranges={ranges} onClose={() => setManaging(false)} onAdd={addRange} onSave={saveDrafts} onRemove={removeRange} onRelocate={relocateRange} /> : null}
    {ranges.length ? <div className="recent-comics-filters" aria-label="筛选最近漫画"><div className="recent-comics-filter-group">{['recent', 'unread', 'all'].map(value => <button type="button" key={value} className={mode === value ? 'active' : ''} onClick={() => setMode(value)}>{value === 'recent' ? '近期' : value === 'unread' ? '只看未翻过' : '全部存货'}</button>)}</div><div className="recent-comics-filter-group">{ranges.map(range => <button type="button" key={range.rangeId} className={`${rangeId === range.rangeId ? 'active ' : ''}recent-comics-range-filter`} onClick={() => setRangeId(rangeId === range.rangeId ? null : range.rangeId)}><span>{range.label}</span>{range.status === 'offline' ? <i title="离线" /> : null}</button>)}</div><button type="button" className="recent-comics-refresh" onClick={focusedRefresh} aria-label="刷新"><RefreshIcon />刷新</button></div> : null}
    {!ranges.length ? <div className="recent-comics-empty"><GridIcon /><h2>还没有关注范围</h2><p>添加平时放漫画的文件夹，之后就能在这里快速找到最近的作品。</p><button type="button" className="btn-primary" onClick={addRange}>添加关注范围</button></div> : items.length ? <VirtualGrid items={items.map(item => ({ ...item, key: item.bookId }))} hasMore={Boolean(data?.nextOffset)} loadingMore={loadingMore} onLoadMore={() => { if (loadingMore || data?.nextOffset == null) return; setLoadingMore(true); load(data.nextOffset, true).finally(() => setLoadingMore(false)); }} preservePositionScope={`${mode}:${rangeId || ''}:${searchQuery}`} renderItem={(item, width, coverHeight, _index, thumbOptions) => { const { key, ...comic } = item; return <GridCard key={key} dataKey={key} width={width} coverHeight={coverHeight} name={item.title} meta={comicMeta(item)} badge={item.unread ? '未翻过' : null} cover={item.cover?.absolutePath ? <Thumb absolutePath={item.cover.absolutePath} mtimeMs={item.cover.mtimeMs} size={item.cover.size} maxEdge={thumbOptions?.maxEdge} priority={thumbOptions?.priority} fastScrolling={thumbOptions?.fastScrolling} /> : <div className="thumb-empty"><FolderIcon /></div>} onClick={() => item.available === false ? setMenu({ point: { x: 0, y: 0 }, item: comic }) : onOpenComic?.(comic)} onContextMenu={event => setMenu({ point: { x: event.clientX, y: event.clientY }, item: comic })} />; }} /> : <div className="recent-comics-empty"><GridIcon /><h2>{emptyMessage}</h2><p>可以换一个筛选条件，或者刷新关注范围。</p></div>}
    <Menu open={Boolean(menu)} point={menu?.point} items={menuItems} onClose={() => setMenu(null)} label="漫画菜单" />
  </section>;
}
