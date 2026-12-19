import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useUILayer } from '../../hooks/useUILayers';
import { getStatus, refresh, selectRoot, removeRoot } from '../../data/cos';
import { CHANNELS, subscribe } from '../../data/ipc';
import { confirmAction } from '../../data/dialog';
import useCosAutoRefresh, { isCosIndexReady } from './useCosAutoRefresh';

function LibraryLocations({
  roots, summary, lastIndexedAt, errors, progressText, actionError, busy, configError,
  onAdd, onRemove, onRetry, onClose
}) {
  useUILayer('dialog', { onClose });
  const dialogRef = useRef(null);
  const [paths, setPaths] = useState(null);
  const [pathAttempt, setPathAttempt] = useState(0);
  const rootIds = roots.map(root => root.id).join('\n');
  useEffect(() => {
    if (!roots.length) return undefined;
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
      {summary ? <p>{Number(summary.setCount).toLocaleString('zh-CN')} 套 · {Number(summary.imageCount).toLocaleString('zh-CN')} 张图片</p> : null}
      {summary ? <p>{Number(summary.characterCount).toLocaleString('zh-CN')} 个角色 · {Number(summary.coserCount).toLocaleString('zh-CN')} 个署名</p> : null}
      {lastIndexedAt ? <p>上次索引：{new Date(lastIndexedAt).toLocaleString('zh-CN')}</p> : null}
      {progressText ? <p role="status">{progressText}</p> : null}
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
                onClick={() => onRemove(root)} disabled={busy || configError}>移除</button>
            </li>
          );
        })}
      </ul>
      {paths === false ? <p role="status">无法读取路径。 <button className="text-button" type="button"
        onClick={() => { setPaths(null); setPathAttempt(attempt => attempt + 1); }}>重新读取</button></p> : null}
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
        <button className="btn-primary" type="button" onClick={onAdd} disabled={busy || configError}>添加图库文件夹</button>
        <button className="text-button" type="button" onClick={onRetry} disabled={busy}>刷新图库</button>
      </footer>
    </dialog>
  );
}

const CosLibraryContext = createContext(null);

function useCosLibraryStatus(enabled) {
  const [status, setStatus] = useState(null);
  const [readError, setReadError] = useState('');
  const [progress, setProgress] = useState(null);
  const statusRequest = useRef(0);

  const loadStatus = useCallback(async () => {
    const request = ++statusRequest.current;
    try {
      const value = await getStatus();
      if (request !== statusRequest.current) return;
      if (!Array.isArray(value?.roots)) throw new Error('没有收到图库状态');
      setStatus(value);
      setReadError('');
    } catch (error) {
      if (request === statusRequest.current) setReadError(error?.message || '无法读取图库状态');
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      // Status events are not observed outside Cos. Drop unfinished progress
      // and read the authoritative state when the user returns.
      setProgress(null);
      setStatus(previous => previous?.refreshing || previous?.state === 'indexing' ? null : previous);
      return undefined;
    }
    loadStatus();
    const offProgress = subscribe(CHANNELS.COS_INDEX_PROGRESS, setProgress);
    const offUpdated = subscribe(CHANNELS.COS_LIBRARY_UPDATED, payload => {
      if (Array.isArray(payload?.roots)) {
        // The main process already broadcasts the complete status.
        statusRequest.current += 1;
        setStatus(payload);
        setReadError('');
      } else if (isCosIndexReady(payload)) {
        setStatus(previous => previous && { ...previous, refreshing: false });
        loadStatus();
      }
      if (isCosIndexReady(payload)) setProgress(null);
      else if (payload?.type === 'index-status') setProgress(previous => previous || {});
    });
    const offSet = subscribe(CHANNELS.COS_SET_UPDATED, loadStatus);
    return () => {
      statusRequest.current += 1;
      offProgress();
      offUpdated();
      offSet();
    };
  }, [enabled, loadStatus]);
  return { status, readError, progress, loadStatus };
}

export function CosLibraryProvider({ enabled, children }) {
  const status = useCosLibraryStatus(enabled);
  return <CosLibraryContext.Provider value={status}>{children}</CosLibraryContext.Provider>;
}

/** Keep status separate from the current result scope; only the active list owns actions. */
export default function useCosLibrary({
  reload, hasContent, loading, listError, noResults, emptyAction, includePeople = true, includeCharacters = false
}) {
  const shared = useContext(CosLibraryContext);
  const local = useCosLibraryStatus(!shared);
  const { status, readError, progress, loadStatus } = shared || local;
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshingHere, setRefreshingHere] = useState(false);
  const [locationsOpen, setLocationsOpen] = useState(false);
  const actionInFlight = useRef(false);

  const runAction = useCallback(async (action, onError) => {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setBusy(true);
    setActionError('');
    try {
      await action();
    } catch {
      setActionError(onError);
    } finally {
      setBusy(false);
      actionInFlight.current = false;
    }
  }, []);

  const runRefresh = useCallback(() => runAction(async () => {
    setRefreshingHere(true);
    try {
      await refresh();
    } finally {
      setRefreshingHere(false);
    }
  }, '未能刷新图库，请重试。'), [runAction]);

  const indexing = Boolean(refreshingHere || progress || status?.refreshing || status?.state === 'indexing');
  const manualRefresh = useCallback(() => { if (!indexing) void runRefresh(); }, [indexing, runRefresh]);
  useCosAutoRefresh(reload, manualRefresh, { includePeople, includeCharacters });

  const roots = status?.roots || [];
  const libraryErrors = status?.errors || [];
  const rootReadErrors = libraryErrors.filter(item => item.rootId && !item.relativePath);
  const blockedIds = new Set([
    ...roots.filter(root => root.status !== 'online').map(root => root.id),
    ...rootReadErrors.map(error => error.rootId)
  ]);
  const syncErrors = [...new Set([readError, listError, status?.configError, status?.refreshError, status?.intakeError].filter(Boolean))];
  const errors = [...libraryErrors, ...syncErrors.map(message => ({ message }))];
  const progressText = indexing
    ? `正在查找套图${progress?.total > 0 ? ` ${progress.processed || 0}/${progress.total}` : '…'}`
    : '';
  const statusLabel = blockedIds.size
    ? `${blockedIds.size} 个位置${rootReadErrors.length ? '暂不可用' : '未连接'}`
    : errors.length ? '图库异常' : progressText;

  const addRoot = () => runAction(selectRoot, '未能添加图库文件夹，请重试。');
  const dropRoot = root => runAction(async () => {
    if (await confirmAction(`从 Cos 图库移除「${root.label}」？`, {
      detail: '磁盘文件不会被修改。',
      confirmLabel: '移除'
    })) await removeRoot(root.id);
  }, '未能移除图库位置，请重试。');

  const emptyLibrary = status && !roots.length && !status.summary?.setCount;
  const failed = !hasContent && Boolean(listError || status?.configError || (!indexing && (status?.state === 'error' || statusLabel)));
  const needsFirstRoot = !hasContent && !failed && !indexing && !loading && emptyLibrary;
  const bodyFeedback = (failed || needsFirstRoot) && !locationsOpen && actionError;
  const label = hasContent && statusLabel ? statusLabel : '图库状态';
  const control = (
    <div className="cos-library-action">
      <button className="text-button" type="button" title="管理图库位置" onClick={() => { setActionError(''); setLocationsOpen(true); }}>
        {label}
      </button>
      {!locationsOpen && !bodyFeedback && actionError ? <span role="status">{actionError}</span> : null}
    </div>
  );

  let emptyState = null;
  if (!hasContent) {
    if (failed) {
      emptyState = <div className="folder-state error" role="alert">
        <div>{blockedIds.size ? '暂时无法读取图库位置' : '暂时无法读取图库'}</div>
        {!status?.configError ? <button className="btn-primary" type="button" disabled={busy || indexing}
          onClick={() => { void loadStatus(); void runRefresh(); }}>重试</button> : null}
        {bodyFeedback ? <span role="status">{bodyFeedback}</span> : null}
      </div>;
    } else if (indexing || loading || !status) {
      emptyState = <div className="folder-state" role="status">{progressText || '读取中…'}</div>;
    } else if (needsFirstRoot) {
      emptyState = <div className="folder-state">
        <button className="btn-primary" type="button" onClick={addRoot} disabled={busy}>添加图库文件夹</button>
        {bodyFeedback ? <span role="status">{bodyFeedback}</span> : null}
      </div>;
    } else {
      emptyState = <div className="folder-state"><div>{noResults}</div>{emptyAction}</div>;
    }
  }

  const dialog = locationsOpen ? <LibraryLocations
    roots={roots} summary={status?.summary} lastIndexedAt={status?.lastIndexedAt}
    errors={errors} progressText={progressText} configError={Boolean(status?.configError)} actionError={actionError}
    busy={busy || indexing} onAdd={addRoot} onRemove={dropRoot} onRetry={runRefresh}
    onClose={() => { setLocationsOpen(false); setActionError(''); }}
  /> : null;
  return { control, emptyState, dialog };
}
