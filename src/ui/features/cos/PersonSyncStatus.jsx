import React, { useState } from 'react';
import HeaderPopover from '../../components/HeaderPopover';

export default function PersonSyncStatus({ problem, refresh, reload }) {
  const [retrying, setRetrying] = useState(false);
  const [retryFailed, setRetryFailed] = useState(false);
  if (!problem) return null;

  const { reason, readAt } = problem;
  const date = readAt ? new Date(readAt) : null;
  const cacheDate = date && Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' }).format(date)
    : null;

  async function retry() {
    setRetrying(true);
    setRetryFailed(false);
    try {
      await refresh();
      if (await reload() === false) setRetryFailed(true);
    } catch {
      setRetryFailed(true);
    } finally {
      setRetrying(false);
    }
  }

  return (
    <HeaderPopover label="顺序资料未更新" warning>
      {cacheDate ? <strong>{cacheDate}缓存</strong> : null}
      <p>{readAt ? '当前沿用上次同步的本地资料，仍可正常浏览。' : '暂未取得顺序资料，仍可浏览现有套图。'}</p>
      <button className="btn-primary" type="button" onClick={retry} disabled={retrying}>
        {retrying ? '正在重试…' : '立即重试'}
      </button>
      {retryFailed ? <p role="status">仍未能更新，请稍后再试。</p> : null}
      <details>
        <summary>查看技术详情</summary>
        <div>{reason}</div>
        {readAt ? <div>{readAt}</div> : null}
      </details>
    </HeaderPopover>
  );
}
