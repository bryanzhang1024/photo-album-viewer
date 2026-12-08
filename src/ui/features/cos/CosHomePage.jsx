import StatusBar from '../../shell/StatusBar';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useUILayer } from '../../hooks/useUILayers';
import PageHeader from '../../shell/PageHeader';
import useBreakpoint from '../../hooks/useBreakpoint';
import CosThumb from '../../components/CosThumb';
import GridCard from '../../components/GridCard';
import { getStatus, listSets, listCharacters, listCosers, refresh, selectRoot, removeRoot } from '../../data/cos';
import { setCardItems, setFavoriteEntry } from './cardItems';
import { CHANNELS, subscribe } from '../../data/ipc';
import { confirmAction } from '../../data/dialog';
import useCosFavorites from './useCosFavorites';
import { isCosIndexReady } from './useCosAutoRefresh';
import { RotateIcon } from '../../icons';
import { RECENT_COS_SORT, RECENT_SET_LIMIT } from '../../../common/cosFirstIntake';
import './cos.css';

function BigCard({ title, count, coverMediaId, onClick }) {
  return (
    <button className="bigcard" type="button" onClick={onClick}>
      <div className="bigcard-cover"><CosThumb mediaId={coverMediaId} /></div>
      <div className="bigcard-body">
        <h2>{title}</h2>
        {count ? <p>{count}</p> : null}
      </div>
    </button>
  );
}

function LibraryLocations({ roots, errors, syncError, actionError, busy, onAdd, onRemove, onRetry, onClose }) {
  useUILayer('dialog', { onClose });
  const dialogRef = useRef(null);
  const [paths, setPaths] = useState(null);
  const [pathAttempt, setPathAttempt] = useState(0);
  const rootIds = JSON.stringify(roots.map(root => root.id));
  useEffect(() => {
    let active = true;
    getStatus({ includeRootPaths: true }).then(result => {
      if (active) setPaths(new Map(result.roots.map(root => [root.id, root.path])));
    }).catch(() => {
      if (active) setPaths(false);
    });
    return () => { active = false; };
  }, [rootIds, pathAttempt]);

  const nativeModal = typeof HTMLDialogElement !== 'undefined' && typeof HTMLDialogElement.prototype.showModal === 'function';

  useEffect(() => {
    if (nativeModal && !dialogRef.current.open) dialogRef.current.showModal();
  }, [nativeModal]);

  return (
    <dialog className="cos-locations" role="dialog" ref={dialogRef} aria-labelledby="cos-locations-title"
      aria-modal="true" open={nativeModal ? undefined : true}
      onCancel={event => { event.preventDefault(); onClose(); }}>
      <header>
        <h2 id="cos-locations-title">管理图库位置</h2>
        <button className="text-button" type="button" onClick={onClose}>关闭</button>
      </header>
      <ul className="cos-location-list">
        {roots.map(root => {
          const issue = errors.find(item => item.rootId === root.id && !item.relativePath);
          return (
            <li key={root.id}>
              <div>
                <strong>{root.label}</strong>
                {paths && paths.get(root.id) ? <div className="cos-dim">{paths.get(root.id)}</div> : null}
                {issue || root.status !== 'online' ? (
                  <div className="cos-location-warning">{issue ? '暂时无法读取' : '未连接'}</div>
                ) : null}
              </div>
              <button className="text-button" type="button" aria-label={`移除 ${root.label}`}
                onClick={() => onRemove(root)} disabled={busy}>移除</button>
            </li>
          );
        })}
      </ul>
      {paths === false ? <p role="status">无法读取路径。 <button className="text-button" type="button"
        onClick={() => { setPaths(null); setPathAttempt(attempt => attempt + 1); }}>重新读取</button></p> : null}
      {syncError ? <p role="status">{syncError}</p> : null}
      {actionError ? <p role="status">{actionError}</p> : null}
      {errors.length ? (
        <details><summary>查看故障详情</summary>
          <ul>{errors.map((item, index) => {
            const root = roots.find(location => location.id === item.rootId);
            const location = [root?.label, item.relativePath].filter(Boolean).join(' / ');
            return <li key={index}>{location ? `${location}：` : ''}{item.message}</li>;
          })}</ul>
        </details>
      ) : null}
      <footer>
        <button className="btn-primary" type="button" onClick={onAdd} disabled={busy}>添加图库文件夹</button>
        <button className="text-button" type="button" onClick={onRetry} disabled={busy}>重试连接</button>
      </footer>
    </dialog>
  );
}

export default function CosHomePage({ onNavigate }) {
  const breakpoint = useBreakpoint();
  const compactHeader = breakpoint === 'medium' || breakpoint === 'small';
  const [status, setStatus] = useState(null);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');
  const [refreshError, setRefreshError] = useState('');
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState(false);
  const actionInFlight = useRef(false);
  const [locationsOpen, setLocationsOpen] = useState(false);
  const { isAlbumFavorited, toggleAlbum, favoriteNotice } = useCosFavorites();
  const [recent, setRecent] = useState([]);
  const [covers, setCovers] = useState({});
  const statusRequest = useRef(0);

  const loadStatus = useCallback(async () => {
    const request = ++statusRequest.current;
    try {
      const value = await getStatus();
      if (request !== statusRequest.current) return;
      setStatus(value);
      setError('');
    } catch (reason) {
      if (request === statusRequest.current) setError(reason?.message || '无法读取图库');
    }
  }, []);

  const runRefresh = useCallback(async () => {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setBusy(true);
    setRefreshError('');
    setActionError('');
    setProgress({ pending: true });
    try {
      await refresh();
    } catch (reason) {
      setProgress(null);
      setRefreshError(reason?.message || '无法刷新图库');
    } finally {
      setBusy(false);
      actionInFlight.current = false;
    }
  }, []);

  useEffect(() => {
    loadStatus();
    const offProgress = subscribe(CHANNELS.COS_INDEX_PROGRESS, setProgress);
    const offUpdated = subscribe(CHANNELS.COS_LIBRARY_UPDATED, (payload) => {
      if (!isCosIndexReady(payload)) return;
      setProgress(null);
      loadStatus();
    });
    const offSet = subscribe(CHANNELS.COS_SET_UPDATED, loadStatus);
    window.addEventListener('pav:refresh', runRefresh);
    return () => {
      statusRequest.current += 1;
      window.removeEventListener('pav:refresh', runRefresh);
      offProgress();
      offUpdated();
      offSet();
    };
  }, [loadStatus, runRefresh]);

  useEffect(() => {
    if (!status) return undefined;
    let alive = true;
    listSets({ ...RECENT_COS_SORT, limit: RECENT_SET_LIMIT })
      .then((result) => {
        if (alive) setRecent(result.items || []);
      })
      .catch(() => {});
    Promise.all([
      listCharacters({ limit: 1 }).catch(() => null),
      listCosers({ limit: 1, groupSingletons: false }).catch(() => null)
    ]).then(([characters, cosers]) => {
      if (!alive) return;
      setCovers({
        character: characters?.items?.[0]?.coverMediaId || null,
        coser: cosers?.items?.[0]?.coverMediaId || null
      });
    });
    return () => {
      alive = false;
    };
  }, [status]);

  const summary = status?.summary;
  const hasContent = summary?.setCount > 0;
  const roots = status?.roots || [];
  const libraryErrors = status?.errors || [];
  const rootReadErrors = libraryErrors.filter(item => item.relativePath === '');
  const blockedIds = new Set([
    ...roots.filter(root => root.status !== 'online').map(root => root.id),
    ...rootReadErrors.map(error => error.rootId)
  ]);
  const indexing = Boolean(progress || status?.refreshing || status?.state === 'indexing');
  const syncErrors = [
    error, refreshError || status?.refreshError, status?.intakeError
  ].filter(Boolean);
  const problems = [...libraryErrors, ...syncErrors.map(message => ({ message }))];
  const hasUnreadableLocation = rootReadErrors.length > 0;
  const statusLabel = blockedIds.size
    ? `${blockedIds.size} 个位置${hasUnreadableLocation ? '暂不可用' : '未连接'} · 查看`
    : problems.length ? '同步异常 · 查看' : '';

  async function changeRoots(update, failure) {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setBusy(true);
    setActionError('');
    try {
      await update();
    } catch {
      setActionError(failure);
    } finally {
      setBusy(false);
      actionInFlight.current = false;
    }
  }

  function dropRoot(root) {
    changeRoots(async () => {
      if (await confirmAction(`从 Cos 图库移除「${root.label}」？`, {
        detail: '磁盘文件不会被修改。',
        confirmLabel: '移除'
      })) await removeRoot(root.id);
    }, '未能移除图库位置，请重试。');
  }

  function addRoot() {
    changeRoots(selectRoot, '未能添加图库文件夹，请重试。');
  }

  return (
    <>
      <PageHeader
        variant={compactHeader ? 'compact' : 'inline'}
        title="Cos 图库"
        count={hasContent ? `${Number(summary.setCount).toLocaleString('zh-CN')} 套 · ${Number(summary.imageCount).toLocaleString('zh-CN')} 张图片` : null}
        controls={roots.length ? (
          <>
            {hasContent && statusLabel ? (
              <button type="button" className="status-pill" onClick={() => setLocationsOpen(true)}>{statusLabel}</button>
            ) : null}
            <button type="button" className="text-button" onClick={() => setLocationsOpen(true)}>管理图库位置</button>
            <span className="cos-refresh">
              <button className="text-button" type="button" onClick={runRefresh} disabled={busy || indexing}>
                <RotateIcon />刷新图库
              </button>
              {indexing ? <span className="cos-dim" role="status">
                正在查找套图{progress?.total > 0 ? ` ${progress.processed || 0}/${progress.total}` : '…'}
              </span> : null}
            </span>
          </>
        ) : null}
      />
      <div className="folder-body">
        {!status ? (
          error ? <div className="folder-state error" role="alert">
            <div>无法读取图库</div>
            <button className="btn-primary" type="button" onClick={loadStatus}>重试</button>
          </div> : <div className="folder-state" role="status">读取中…</div>
        ) : status.configError ? (
          <div className="folder-state error" role="alert">{status.configError}</div>
        ) : !roots.length && !hasContent ? (
          <div className="folder-state">
            <button className="btn-primary" type="button" onClick={addRoot} disabled={busy}>添加图库文件夹</button>
            {busy ? <span role="status">正在查找套图…</span> : null}
            {actionError ? <span role="status">{actionError}</span> : null}
          </div>
        ) : !hasContent ? (
          !indexing && (statusLabel ? <div className="folder-state" role="status">
            <div>{blockedIds.size ? '暂时无法读取图库位置' : '暂时无法更新图库'}</div>
            <button type="button" className="btn-primary" onClick={runRefresh} disabled={busy}>重试</button>
          </div> : <div className="folder-state">暂无套图</div>)
        ) : (
          <div className="cos-scroll">
            <div className="cos-big-grid">
              <BigCard title="按角色" count={`${Number(summary.characterCount).toLocaleString('zh-CN')} 个角色`}
                coverMediaId={covers.character} onClick={() => onNavigate?.({ kind: 'cos-characters' })} />
              <BigCard title="按署名" count={`${Number(summary.coserCount).toLocaleString('zh-CN')} 个署名`}
                coverMediaId={covers.coser} onClick={() => onNavigate?.({ kind: 'cos-cosers' })} />
              <BigCard title="全部作品" coverMediaId={recent[0]?.coverMediaId}
                onClick={() => onNavigate?.({ kind: 'cos-sets', viewKind: 'all' })} />
            </div>
            <div className="cos-section-head">
              <h2>最近添加</h2>
              {indexing ? <span className="cos-dim">正在同步新套图…</span> : null}
            </div>
            {!indexing && !recent.length && !status?.intakeError ? <p className="cos-dim">暂无添加记录</p> : null}
            <div className="card-grid">
              {setCardItems(recent).map((card) => {
                const entry = setFavoriteEntry(card.payload);
                return (
                  <GridCard
                    key={card.key}
                    dataKey={card.key}
                    name={card.name}
                    meta={card.meta}
                    badge={card.badge}
                    cover={<CosThumb mediaId={card.coverMediaId} deferRequest />}
                    favorited={entry ? isAlbumFavorited(entry.path, entry.cosSetId) : false}
                    onToggleFavorite={entry ? () => toggleAlbum(entry) : undefined}
                    onClick={() => onNavigate?.({
                      kind: 'cos-set', setId: card.payload.id, name: card.name,
                      origin: { viewKind: 'recent' }
                    })}
                  />
                );
              })}
            </div>
          </div>
        )}
      </div>
      <StatusBar>{favoriteNotice}</StatusBar>
      {locationsOpen ? <LibraryLocations
        roots={roots} errors={problems} actionError={actionError}
        syncError={syncErrors.length ? '部分图库资料未能更新。' : ''}
        busy={busy || indexing} onAdd={addRoot} onRemove={dropRoot} onRetry={runRefresh}
        onClose={() => setLocationsOpen(false)}
      /> : null}
    </>
  );
}
