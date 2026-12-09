import React, { useCallback, useEffect, useMemo, useState } from 'react';
import PageHeader from '../../shell/PageHeader';
import Thumb from '../../components/Thumb';
import { usePaneCommandOwner } from '../../hooks/usePaneLayout';
import useBreakpoint, { isNarrowBreakpoint } from '../../hooks/useBreakpoint';
import { FolderIcon } from '../../icons';
import { getDirectoryLevel } from '../../data/directory';
import { listRecentLocations, forgetLocation } from '../../data/recentLocations';
import {
  buildSourceEntries,
  registeredRootPaths,
  mergeFeed,
  countToday,
  formatWhen,
  FEED_LIMIT
} from './rootsActivity';
import './roots.css';
const RESUME_LIMIT = 2;
const SKELETON_KEYS = ['s1', 's2', 's3', 's4', 's5', 's6'];

function segmentName(source, relativePath) {
  const segments = String(relativePath || '').split('/').filter(Boolean);
  if (segments.length === 0) return source?.label || '来源根';
  return segments[segments.length - 1];
}

/** 一张「接着看」卡：封面 + 名称 + 来源/张数/上次打开时间。 */
function ResumeCard({ item, source, onOpen }) {
  const samples = (item.coverSamples || []).slice(0, 4);
  // 容器目录（还有子文件夹）用 2×2 拼贴；套图这种直接一层的用单图，更好认。
  const collage = Number(item.childCount) > 0 && samples.length >= 3;
  return (
    <button
      className="resume-card"
      type="button"
      onClick={() => onOpen(item.sourceId, item.relativePath)}
      title={item.relativePath ? `${source?.label || ''}/${item.relativePath}` : (source?.label || '')}
    >
      <span className="resume-cover">
        {collage ? (
          <span className="roots-collage">
            {samples.map((sample) => (
              <Thumb key={sample} rootPath={source?.rootPath} relativePath={sample} />
            ))}
          </span>
        ) : samples.length > 0 ? (
          <Thumb rootPath={source?.rootPath} relativePath={samples[0]} />
        ) : (
          <span className="resume-cover-empty"><FolderIcon /></span>
        )}
      </span>
      <span className="resume-shade" />
      <span className="resume-body">
        <span className="resume-name">{segmentName(source, item.relativePath)}</span>
        <span className="resume-meta">
          {source?.label || '来源'} · {(Number(item.imageCount) || 0).toLocaleString('zh-CN')} 张 · {formatWhen(item.at)}
        </span>
      </span>
    </button>
  );
}

/**
 * 「文件夹」页（4.6.0 起）：接着看 + 最近有变化。
 *
 * 来源清单留在侧栏；这页只回答两件侧栏回答不了的事：
 * 上次看到哪、最近几天有哪些文件夹变了。
 */
export default function RootsPage({ sources = [], onOpenLocation, onOpenFolder, showSourceChoices = false }) {
  const focused = usePaneCommandOwner();
  const breakpoint = useBreakpoint();
  const narrow = isNarrowBreakpoint(breakpoint);
  const [activity, setActivity] = useState({});
  const [failed, setFailed] = useState({});
  const [pendingSources, setPendingSources] = useState(sources.length);
  const [resume, setResume] = useState(null);
  const [resumeUnavailable, setResumeUnavailable] = useState(false);
  const [refreshRequest, setRefreshRequest] = useState(null);
  const refresh = useCallback(() => setRefreshRequest({ sources, forceRefresh: true }), [sources]);
  const recheck = useCallback(() => setRefreshRequest({ sources, forceRefresh: false }), [sources]);
  const refreshOptions = useMemo(() => (
    refreshRequest?.sources === sources && refreshRequest.forceRefresh ? { forceRefresh: true } : null
  ), [refreshRequest, sources]);

  useEffect(() => {
    if (focused) window.addEventListener('pav:refresh', refresh);
    window.addEventListener('focus', recheck);
    return () => {
      window.removeEventListener('pav:refresh', refresh);
      window.removeEventListener('focus', recheck);
    };
  }, [focused, refresh, recheck]);

  const sourcesById = useMemo(() => {
    const map = new Map();
    (sources || []).forEach((source) => map.set(source.sourceId, source));
    return map;
  }, [sources]);

  // 接着看：本地记录 → 过滤掉已移除的来源 → 取前两条 → 读封面与张数。
  useEffect(() => {
    let alive = true;
    setResumeUnavailable(false);
    const records = listRecentLocations()
      .map((record) => ({ record, source: sourcesById.get(record.sourceId) }))
      .filter(({ source }) => Boolean(source))
      .slice(0, RESUME_LIMIT);

    if (records.length === 0) {
      setResume([]);
      return () => { alive = false; };
    }

    setResume((previous) => records.map(({ record }) => {
      const existing = refreshRequest?.sources === sources && previous?.find((item) => (
        item.sourceId === record.sourceId && item.relativePath === record.relativePath
      ));
      return {
        ...record,
        coverSamples: existing?.coverSamples ?? [],
        imageCount: existing?.imageCount ?? 0,
        childCount: existing?.childCount ?? 0
      };
    }));

    records.forEach(({ record, source }) => {
      getDirectoryLevel(source, record.relativePath, refreshOptions)
        .then((snapshot) => {
          if (!alive) return;
          setResume((prev) => (prev || []).map((item) => (
            item.sourceId === record.sourceId
              ? {
                ...item,
                coverSamples: (snapshot?.approximate?.coverSamples || []).slice(0, 4),
                imageCount: snapshot?.facts?.directMediaCount || 0,
                childCount: snapshot?.facts?.childDirectoryCount || 0
              }
              : item
          )));
        })
        .catch(async (error) => {
          if (!alive) return;
          setResume((prev) => (prev || []).filter((item) => item.sourceId !== record.sourceId));

          // ENOENT can mean either a deleted subfolder or an unmounted source.
          if (record.relativePath && (error?.code === 'ENOENT' || error?.code === 'ENOTDIR')) {
            const root = await getDirectoryLevel(source, '', refreshOptions).catch(() => null);
            if (!alive) return;
            if (root && (!root.status || root.status === 'ready')) {
              forgetLocation(record.sourceId, record);
              return;
            }
          }
          setResumeUnavailable(true);
        });
    });

    return () => { alive = false; };
  }, [sources, sourcesById, refreshRequest, refreshOptions]);

  // 最近有变化：每个来源根的首层快照，逐条填进来（不阻塞首屏）。
  useEffect(() => {
    if (sources.length === 0) {
      setActivity({});
      setFailed({});
      setPendingSources(0);
      return undefined;
    }
    let alive = true;
    if (refreshRequest?.sources !== sources) setActivity({});
    setFailed({});
    setPendingSources(sources.length);
    const registeredPaths = registeredRootPaths(sources);
    const now = Date.now();

    sources.forEach((source) => {
      getDirectoryLevel(source, '', refreshOptions)
        .then((snapshot) => {
          if (!alive) return;
          setActivity((prev) => ({
            ...prev,
            [source.sourceId]: buildSourceEntries(source, snapshot, { registeredPaths, now })
          }));
        })
        .catch((error) => {
          if (!alive) return;
          setActivity((prev) => {
            const next = { ...prev };
            delete next[source.sourceId];
            return next;
          });
          setFailed((prev) => ({
            ...prev,
            [source.sourceId]: error?.message || '这个位置暂时读不到'
          }));
        })
        .finally(() => {
          if (alive) setPendingSources((count) => count - 1);
        });
    });

    return () => { alive = false; };
  }, [sources, refreshRequest, refreshOptions]);

  const allEntries = useMemo(() => mergeFeed(activity, Number.POSITIVE_INFINITY), [activity]);
  const feed = useMemo(() => allEntries.slice(0, FEED_LIMIT), [allEntries]);
  const todayCount = useMemo(() => countToday(allEntries), [allEntries]);
  const failedCount = Object.keys(failed).length;
  const settledCount = sources.length - pendingSources;
  const scanning = pendingSources > 0;

  const countText = useMemo(() => {
    if (sources.length === 0) return '';
    const base = `${sources.length} 个位置`;
    return todayCount > 0 ? `${base} · 今天 ${todayCount} 个有改动` : base;
  }, [sources.length, todayCount]);

  const feedHint = scanning
    ? `正在读取 ${settledCount}/${sources.length} 个位置…`
    : '最近 7 天';

  const open = (sourceId, relativePath) => {
    onOpenLocation?.(sourceId, relativePath);
  };

  return (
    <>
      <PageHeader
        title="文件夹"
        count={countText}
        controls={onOpenFolder ? (
          <button
            className="text-button"
            type="button"
            onClick={(event) => onOpenFolder(event.currentTarget)}
          >
            打开文件夹
          </button>
        ) : null}
      />
      <div className="roots-body">
        {sources.length === 0 ? (
          <div className="roots-empty">
            <p>还没有照片来源。选一个文件夹加进来，就能在这里浏览。</p>
            <button
              className="button-primary"
              type="button"
              onClick={(event) => onOpenFolder?.(event.currentTarget)}
            >
              打开文件夹
            </button>
          </div>
        ) : (
          <>
            {showSourceChoices ? (
              <section className="roots-section">
                <div className="roots-section-head"><h2>选一个位置</h2></div>
                <div className="roots-source-choices">
                  {sources.map(source => (
                    <button key={source.sourceId} className="text-button" type="button"
                      onClick={() => open(source.sourceId, '')}>{source.label}</button>
                  ))}
                </div>
              </section>
            ) : null}
            <section className="roots-section">
              <div className="roots-section-head">
                <h2>接着看</h2>
              </div>
              {resume && resume.length > 0 ? (
                <div className={`resume-row${narrow || resume.length === 1 ? ' single' : ''}`}>
                  {resume.map((item) => (
                    <ResumeCard
                      key={item.sourceId}
                      item={item}
                      source={sourcesById.get(item.sourceId)}
                      onOpen={open}
                    />
                  ))}
                </div>
              ) : (
                <div className="roots-hint-row">
                  <span>还没有打开过文件夹</span>
                  <button
                    className="text-button"
                    type="button"
                    onClick={(event) => onOpenFolder?.(event.currentTarget)}
                  >
                    选一个位置
                  </button>
                </div>
              )}
            </section>

            <section className="roots-section">
              <div className="roots-section-head">
                <h2>最近有变化</h2>
                <span>{feedHint}</span>
              </div>
              {feed.length > 0 ? (
                <div className="feed">
                  {feed.map((item) => (
                    <button
                      className="feed-row"
                      type="button"
                      key={item.key}
                      onClick={() => open(item.sourceId, item.relativePath)}
                      title={`${item.sourceLabel}/${item.relativePath}`}
                    >
                      <span className="feed-thumb">
                        {item.cover ? (
                          <Thumb
                            rootPath={sourcesById.get(item.sourceId)?.rootPath}
                            relativePath={item.cover}
                          />
                        ) : <span className="feed-thumb-empty" />}
                      </span>
                      <span className="feed-name">{item.name}</span>
                      <span className="feed-source">{item.sourceLabel}</span>
                      <span className="feed-count">{item.imageCount.toLocaleString('zh-CN')} 张</span>
                      <span className="feed-when">{formatWhen(item.mtimeMs)}</span>
                    </button>
                  ))}
                </div>
              ) : scanning ? (
                <div className="feed" aria-label="正在读取">
                  {SKELETON_KEYS.map((key) => (
                    <div className="feed-row feed-skeleton" key={key}>
                      <span className="feed-thumb skeleton-block" />
                      <span className="feed-name skeleton-block" />
                      <span className="feed-source skeleton-block" />
                      <span className="feed-count skeleton-block" />
                    </div>
                  ))}
                </div>
              ) : (
                <div className="roots-hint-row">最近 7 天没有新内容</div>
              )}
            </section>

            {failedCount > 0 || resumeUnavailable ? (
              <div className="roots-foot">
                <span>{failedCount ? `${failedCount} 个位置读不到` : '有上次打开的位置暂时读不到'}</span>
                <button className="text-button" type="button" onClick={refresh}>
                  重试
                </button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </>
  );
}
