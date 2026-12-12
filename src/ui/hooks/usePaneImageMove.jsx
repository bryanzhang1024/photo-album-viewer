import React, { createContext, useEffect, useRef, useState } from 'react';
import { interpretQuery, matchesQuery } from '../../common/search-query';
import { IMAGE_MOVE_TYPE, isImageMoveDrag, requestImageMove } from '../data/imageMove';

export const PaneImageMoveContext = createContext(null);
const EXPIRED = '这次拖拽已过期，请重新拖拽';
const INVALID = '只能移到对侧当前打开的普通文件夹';

const folderRef = pane => pane.source ? {
  sourceId: pane.source.sourceId, relativePath: pane.location.relativePath || ''
} : null;
const visitKey = pane => JSON.stringify([pane.activeTabId, folderRef(pane)]);

export default function usePaneImageMove(split, panes, hasOverlay) {
  const drag = useRef(null);
  const hover = useRef(null);
  const sequence = useRef(0);
  const busy = useRef(false);
  const [hint, setHint] = useState(null);
  const [notices, setNotices] = useState({});
  const [workingPane, setWorkingPane] = useState(null);
  const [workingAction, setWorkingAction] = useState(null);

  const paneVisits = Object.entries(panes).map(([id, pane]) => `${id}:${visitKey(pane)}`).join('|');

  useEffect(() => {
    setNotices(previous => {
      let changed = false;
      const next = { ...previous };
      for (const [id, pane] of Object.entries(panes)) {
        if (next[id] && next[id].visit && next[id].visit !== visitKey(pane)) {
          next[id] = null;
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  }, [paneVisits]);

  useEffect(() => {
    const clear = () => {
      drag.current = null;
      hover.current = null;
      setHint(null);
    };
    window.addEventListener('dragend', clear);
    return () => window.removeEventListener('dragend', clear);
  }, []);

  const ask = async request => {
    try {
      return await requestImageMove(request) || { error: '无法移动图片，请重试' };
    } catch {
      return { error: '无法移动图片，请重试' };
    }
  };

  const start = (event, id, images) => {
    const transfer = event.dataTransfer;
    const directory = folderRef(panes[id]);
    if (!transfer || !split || busy.current || !directory || hasOverlay()) {
      event.preventDefault();
      return;
    }
    const token = String(++sequence.current);
    transfer.setData(IMAGE_MOVE_TYPE, token);
    transfer.effectAllowed = 'move';
    drag.current = {
      id, token, visit: visitKey(panes[id]),
      request: ask({ action: 'begin', directory, images })
    };
  };

  const update = (id, fields) => setNotices(previous => ({
    ...previous, [id]: { ...previous[id], ...fields, visit: visitKey(panes[id]) }
  }));

  const resolveHover = (id, event) => {
    const target = panes[id];
    const current = drag.current;
    const key = visitKey(target);
    const folderBody = event.target.closest?.('[data-folder-move-target="true"]');
    let error = '';
    if (!current || current.visit !== visitKey(panes[current.id])) error = EXPIRED;
    else if (!split || current.id === id || !target.source || !folderBody
      || !event.currentTarget.contains(folderBody) || hasOverlay() || busy.current) error = INVALID;

    const previous = hover.current;
    if (previous?.key === key && previous.id === id && previous.drag === current && previous.error === error) {
      return previous;
    }

    const state = { id, key, drag: current, error, result: null };
    hover.current = state;
    if (error) {
      state.result = { error };
      setHint({ id, key, error });
    } else {
      setHint({ id, key, pending: true });
      state.request = current.request.then(async begin => {
        if (begin.error) return begin;
        const preview = await ask({ action: 'preview', ticket: begin.ticket, directory: folderRef(target) });
        return { ...preview, ticket: begin.ticket };
      }).then(result => {
        state.result = result;
        if (hover.current === state) setHint({ ...result, id, key });
        return result;
      });
    }
    return state;
  };

  const complete = async (id, action, fields, searchQuery = '') => {
    if (busy.current) return;
    busy.current = true;
    setWorkingPane(id);
    setWorkingAction(action);
    const result = await ask({ action, ...fields });
    busy.current = false;
    setWorkingPane(null);
    setWorkingAction(null);
    if (result.error) {
      setNotices(previous => ({
        ...previous,
        [id]: { error: result.error, result: result.skipped?.length ? { skipped: result.skipped } : null, action, undo: false,
          visit: visitKey(panes[id]) }
      }));
      return;
    }
    if (action === 'retry-favorites') {
      setNotices(previous => ({
        ...previous,
        [id]: { ...previous[id], error: '', result: { ...previous[id].result, ...result },
          undo: result.favoritesPending > 0 ? previous[id]?.undo : false,
          action: result.favoritesPending > 0 ? previous[id]?.action : 'retry-favorites', visit: visitKey(panes[id]) }
      }));
      return;
    }
    const query = interpretQuery(searchQuery);
    const filtered = query.key && result.moved?.some(item => !matchesQuery(query, [item.toName]));
    setNotices(previous => ({
      ...previous,
      [id]: {
        error: '', result, action, filtered,
        undo: action !== 'paste' && (result.canUndo ?? Boolean(result.operation && result.moved?.length))
        , visit: visitKey(panes[id])
      }
    }));
  };

  const pasteFromClipboard = async (id, mode = 'copy') => {
    const target = panes[id];
    const directory = target?.location?.kind === 'folder' ? folderRef(target) : null;
    if (!directory || hasOverlay() || busy.current) return;
    await complete(id, mode === 'move' ? 'move-paste' : 'paste', { directory }, target.searchQuery);
  };

  const dropProps = id => ({
    onDragOver: event => {
      if (!isImageMoveDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      const state = resolveHover(id, event);
      event.dataTransfer.dropEffect = state.result?.plan ? 'move' : 'none';
    },
    onDragLeave: event => {
      const next = event.relatedTarget;
      if (next?.nodeType && event.currentTarget.contains(next)) return;
      if (hover.current?.id !== id) return;
      hover.current = null;
      setHint(null);
    },
    onDrop: async event => {
      if (!isImageMoveDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      const current = drag.current;
      const searchQuery = panes[id].searchQuery;
      const state = resolveHover(id, event);
      drag.current = null;
      hover.current = null;
      setHint(null);
      if (!current || event.dataTransfer.getData(IMAGE_MOVE_TYPE) !== current.token) {
        update(id, { error: EXPIRED });
        return;
      }
      const result = state.result || await state.request;
      if (!result.plan) {
        update(id, { error: result.error || INVALID });
        return;
      }
      // Commit the main-process plan from this exact drop, not the tab that
      // happens to be visible when the async preview/confirmation completes.
      await complete(id, 'commit', { ticket: result.ticket, plan: result.plan }, searchQuery);
    }
  });

  return {
    context: split ? { start } : null,
    dropProps,
    pasteFromClipboard,
    feedback(id) {
      const visibleHint = hint?.id === id && hint.key === visitKey(panes[id]) ? hint : null;
      const notice = notices[id];
      const operation = notice?.result?.operation;
      return <MoveFeedback hint={split ? visibleHint : null} notice={notice}
        working={workingPane === id} workingAction={workingAction} busy={workingPane !== null}
        undo={() => complete(id, 'undo', { operation })}
        retry={() => complete(id, 'retry-favorites', { operation })}
        dismiss={() => setNotices(previous => ({ ...previous, [id]: null }))}
        expireUndo={() => setNotices(previous => ({ ...previous, [id]: previous[id] ? { ...previous[id], undo: false } : previous[id] }))}
        autoDismiss={() => setNotices(previous => ({ ...previous, [id]: null }))} />;
    }
  };
}

function targetDirectoryName(to) {
  const value = to?.relativePath || to?.absolute || '';
  const pieces = String(value).split(/[\\/]/).filter(Boolean);
  return pieces.at(-1) || '';
}

function MoveFeedback({ hint, notice, working, workingAction, busy, undo, retry, dismiss, expireUndo, autoDismiss }) {
  const paused = useRef(false);
  const timer = useRef(null);
  const remaining = useRef(null);
  const started = useRef(0);
  const autoDismissRef = useRef(autoDismiss);
  const expireUndoRef = useRef(expireUndo);
  const exceptional = Boolean(notice?.error || notice?.result?.skipped?.length || notice?.result?.favoritesPending);
  const timerMode = !notice
    ? null
    : (exceptional ? (notice.undo ? 'expireUndo' : null) : 'autoDismiss');
  const timerDuration = !timerMode
    ? null
    : (timerMode === 'expireUndo'
      ? 10000
      : (notice.undo ? 10000 : 4500));

  useEffect(() => {
    autoDismissRef.current = autoDismiss;
    expireUndoRef.current = expireUndo;
  }, [autoDismiss, expireUndo]);

  const schedule = (delay, mode) => {
    clearTimeout(timer.current);
    timer.current = null;
    if (delay === null || !mode) return;
    started.current = Date.now();
    timer.current = setTimeout(() => {
      timer.current = null;
      remaining.current = null;
      if (mode === 'expireUndo') expireUndoRef.current();
      else autoDismissRef.current();
    }, delay);
  };

  useEffect(() => {
    clearTimeout(timer.current);
    timer.current = null;
    paused.current = false;
    remaining.current = timerDuration;
    if (timerDuration === null) return undefined;
    schedule(timerDuration, timerMode);
    return () => {
      clearTimeout(timer.current);
      timer.current = null;
    };
  }, [notice, timerMode, timerDuration]);

  const pause = () => {
    if (paused.current || !timer.current || timerDuration === null) return;
    clearTimeout(timer.current);
    timer.current = null;
    const base = remaining.current ?? timerDuration;
    remaining.current = Math.max(0, base - (Date.now() - started.current));
    paused.current = true;
  };
  const resume = () => {
    if (!paused.current) return;
    paused.current = false;
    if (timerMode && remaining.current !== null) {
      schedule(remaining.current, timerMode);
    }
  };
  if (hint) {
    return <div className="pane-move-hint" data-valid={Boolean(hint.plan)} role="status">
      <span>{hint.error || (hint.pending ? '正在检查投放位置…' : `移动 ${hint.count} 张到「${hint.title}」`)}</span>
    </div>;
  }
  if (working) {
    return <div className="pane-move-notice" role="status">
      {workingAction === 'paste' ? '正在粘贴图片…' : '正在处理图片移动…'}
    </div>;
  }
  if (!notice) return null;
  const { error, result, action, filtered } = notice;
  const count = result?.moved?.length || 0;
  const skipped = result?.skipped || [];
  const pending = result?.favoritesPending || 0;
  const hasMoved = Boolean(result?.moved);
  const verb = action === 'undo' ? '已撤销' : action === 'paste' ? '已粘贴' : '已移动';
  const destination = targetDirectoryName(result?.to);
  const summary = result && [
    hasMoved ? `${verb} ${count} 张${action !== 'undo' ? (destination ? `到「${destination}」` : '') : ''}` : '',
    skipped.length ? `跳过 ${skipped.length} 张` : '',
    pending ? `${pending} 张收藏待同步` : '',
    filtered ? '有图片已到达，但不符合当前搜索' : ''
  ].filter(Boolean).join(' · ');
  return <div className="pane-move-notice" onMouseEnter={pause} onMouseLeave={resume} onFocus={pause} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) resume();
  }}>
    <span role="status">{[error, summary].filter(Boolean).join(' · ')}</span>
    {notice.undo ? <button type="button" disabled={busy} onClick={undo}>撤销</button> : null}
    {pending ? <button type="button" disabled={busy} onClick={retry}>重试同步</button> : null}
    {skipped.length ? <details>
      <summary>跳过明细</summary>
      <ul>{skipped.map(item => <li key={item.name}>
        {item.name}：{item.error}{item.copyLeft ? '（目标可能保留了安全副本）' : ''}
        {item.recoveryPath ? `；暂存文件：${item.recoveryPath}` : ''}
      </li>)}</ul>
    </details> : null}
    <button type="button" onClick={dismiss}>关闭</button>
  </div>;
}
