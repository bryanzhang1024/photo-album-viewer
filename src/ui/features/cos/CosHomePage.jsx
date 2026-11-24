import React, { useCallback, useEffect, useRef, useState } from 'react';
import PageHeader from '../../shell/PageHeader';
import useBreakpoint from '../../hooks/useBreakpoint';
import StatusBar from '../../shell/StatusBar';
import CosThumb from '../../components/CosThumb';
import GridCard from '../../components/GridCard';
import { getStatus, listSets, listCharacters, listCosers, refresh, selectRoot, removeRoot } from '../../data/cos';
import { setCardItems } from './cardItems';
import { CHANNELS } from '../../data/ipc';
import { RotateIcon } from '../../icons';
import './cos.css';

import { statusHint } from '../../data/shortcuts';

const STATUS_HINTS = statusHint('cos');

function BigCard({ title, count, hint, coverMediaId, onClick }) {
  return (
    <button className="bigcard" type="button" onClick={onClick}>
      <div className="bigcard-cover"><CosThumb mediaId={coverMediaId} /></div>
      <div className="bigcard-body">
        <h2>{title}</h2>
        <p>{count}</p>
        <span className="bigcard-hint">{hint}</span>
      </div>
    </button>
  );
}

export default function CosHomePage({ onNavigate }) {
  const breakpoint = useBreakpoint();
  const compactHeader = breakpoint === 'medium' || breakpoint === 'small';
  const [status, setStatus] = useState(null);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');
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
      if (request === statusRequest.current) setError(reason?.message || 'Cos 图库初始化失败');
    }
  }, []);

  const runRefresh = useCallback(async () => {
    try {
      await refresh();
      await loadStatus();
    } catch (reason) {
      window.alert(reason?.message || '刷新索引失败');
    } finally {
      setProgress(null);
    }
  }, [loadStatus]);

  useEffect(() => {
    loadStatus();
    const api = window.electronAPI;
    const onProgress = (payload) => {
      setProgress(payload?.done ? null : payload);
      if (payload?.done) loadStatus();
    };
    const onLibraryUpdated = (payload) => {
      if (payload?.refreshing) return;
      setProgress(null);
      loadStatus();
    };
    const offProgress = api?.on?.(CHANNELS.COS_INDEX_PROGRESS, onProgress);
    const offUpdated = api?.on?.(CHANNELS.COS_LIBRARY_UPDATED, onLibraryUpdated);
    window.addEventListener('pav:refresh', runRefresh);
    return () => {
      statusRequest.current += 1;
      window.removeEventListener('pav:refresh', runRefresh);
      if (typeof offProgress === 'function') offProgress();
      else api?.removeListener?.(CHANNELS.COS_INDEX_PROGRESS, onProgress);
      if (typeof offUpdated === 'function') offUpdated();
      else api?.removeListener?.(CHANNELS.COS_LIBRARY_UPDATED, onLibraryUpdated);
    };
  }, [loadStatus, runRefresh]);

  useEffect(() => {
    if (!status) return undefined;
    let alive = true;
    listSets({ sortBy: 'firstIntakeAt', sortDirection: 'desc', limit: 200 })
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
  const countText = summary
    ? `${Number(summary.setCount).toLocaleString('zh-CN')} 套 · ${Number(summary.imageCount).toLocaleString('zh-CN')} 张图片`
    : error ? '读取失败' : '读取中…';
  const roots = status?.roots || [];
  const rootReadErrors = (status?.errors || []).filter(item => item.relativePath === '');
  const indexing = Boolean(progress || status?.state === 'indexing');
  const indexReadFailed = rootReadErrors.length > 0 || Boolean(status?.refreshError);

  const dropRoot = async (root) => {
    const confirmed = window.confirm(`从 Cos 图库移除「${root.label}」？只移除索引配置，不修改磁盘文件。`);
    if (!confirmed) return;
    try {
      const next = await removeRoot(root.id);
      setStatus(next);
    } catch (reason) {
      window.alert(reason?.message || '移除根目录失败');
    }
  };

  const addRoot = async () => {
    try {
      const next = await selectRoot();
      setStatus(next);
    } catch (reason) {
      window.alert(reason?.message || '添加根目录失败');
    }
  };

  return (
    <>
      <PageHeader
        variant={compactHeader ? 'compact' : 'inline'}
        title="Cos 图库"
        count={countText}
        controls={(
          <button className="tool-text" type="button" onClick={runRefresh}>
            <RotateIcon />
            <span>刷新索引</span>
          </button>
        )}
      />
      <div className="folder-body">
        {error ? <div className="folder-state error">{error}</div> : null}

        {indexing ? (
          <div className="cos-banner">
            <span className="cos-spinner" />
            <span>正在建立索引</span>
            <span className="cos-dim">{progress ? `${progress.processed || 0} / ${progress.total || 0}` : '准备中…'}</span>
            <span className="cos-grow" />
            <span className="cos-dim">建好后会缓存，下次打开只需几秒</span>
          </div>
        ) : null}
        {roots.some(root => root.status !== 'online' && !rootReadErrors.some(item => item.rootId === root.id)) ? (
          <div className="cos-banner offline">
            <span>部分图库根目录离线，相关套图会标记为不可用；接回磁盘后点「刷新索引」即可恢复。</span>
          </div>
        ) : null}
        <div className="cos-scroll">
          {indexReadFailed ? (
            <div className="folder-state error" role="alert">
              {status?.refreshError && <div>{status.refreshError}</div>}
              {rootReadErrors.map(item => (
                <div key={item.rootId}>{roots.find(root => root.id === item.rootId)?.label || '图库根目录'}：{item.message}</div>
              ))}
              <button className="btn-primary" type="button" onClick={runRefresh}>重试</button>
            </div>
          ) : null}
          {status && summary?.setCount === 0 && !roots.length ? (
            <div className="folder-state">
              <div>还没有 Cos 索引。添加图库根目录后会开始建立索引。</div>
              <button className="btn-primary" type="button" onClick={addRoot}>添加根目录</button>
            </div>
          ) : null}
          {summary?.setCount === 0 && roots.length > 0 && status.state === 'ready' && !indexing && !indexReadFailed ? (
            <div className="folder-state">暂无可索引的套图</div>
          ) : null}
          <div className="cos-big-grid">
            <BigCard
              title="按角色"
              count={summary ? `${Number(summary.characterCount).toLocaleString('zh-CN')} 个角色` : '—'}
              hint="角色 · 造型 · 套图"
              coverMediaId={covers.character}
              onClick={() => onNavigate?.({ kind: 'cos-characters' })}
            />
            <BigCard
              title="按署名"
              count={summary ? `${Number(summary.coserCount).toLocaleString('zh-CN')} 个署名` : '—'}
              hint="人物、组织与发行来源"
              coverMediaId={covers.coser}
              onClick={() => onNavigate?.({ kind: 'cos-cosers' })}
            />
            <BigCard
              title="全部作品"
              count={summary ? `${Number(summary.setCount).toLocaleString('zh-CN')} 套作品` : '—'}
              hint="名称、署名、角色与主题搜索"
              coverMediaId={recent[0]?.coverMediaId || null}
              onClick={() => onNavigate?.({ kind: 'cos-sets', viewKind: 'all' })}
            />
          </div>

          <div className="cos-roots-row">
            <span className="cos-dim">图库根目录</span>
            {(status?.roots || []).map((root) => (
              <span className={`cos-chip${root.status === 'online' ? '' : ' offline'}`} key={root.id}>
                {root.label}
                <button className="cos-chip-x" type="button" aria-label={`移除 ${root.label}`}
                  onClick={() => dropRoot(root)}>×</button>
              </span>
            ))}
            <button className="cos-chip add" type="button" onClick={addRoot}>＋ 添加</button>
          </div>

          <div className="cos-section-head">最近添加</div>
          {status?.intakeError && <p className="cos-dim">{status.intakeError}</p>}
          {!recent.length && !status?.intakeError && <p className="cos-dim">暂无已确认的入库记录</p>}
          <div className="card-grid">
            {setCardItems(recent).map((card) => (
              <GridCard
                key={card.key}
                dataKey={card.key}
                name={card.name}
                meta={card.meta}
                badge={card.badge}
                cover={<CosThumb mediaId={card.coverMediaId} deferRequest />}
                onClick={() => onNavigate?.({ kind: 'cos-set', setId: card.payload.id })}
              />
            ))}
          </div>
        </div>
      </div>
      <StatusBar
        left={status?.roots ? `${status.roots.length} 个根目录` : '未加载根目录'}
        right={STATUS_HINTS}
      />
    </>
  );
}
