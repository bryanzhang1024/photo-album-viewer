import React, { useState } from 'react';
import HeaderPopover from '../../components/HeaderPopover';

function RetryWarning({ label, description, reason, refresh }) {
  const [retrying, setRetrying] = useState(false);
  const [retryFailed, setRetryFailed] = useState(false);

  async function retry() {
    setRetrying(true);
    setRetryFailed(false);
    try {
      await refresh();
    } catch {
      setRetryFailed(true);
    } finally {
      setRetrying(false);
    }
  }

  return (
    <HeaderPopover label={label} warning>
      <p>{description}</p>
      <button className="btn-primary" type="button" onClick={retry} disabled={retrying}>
        {retrying ? '正在重试…' : '立即重试'}
      </button>
      {retryFailed ? <p role="status">仍未能更新，请稍后再试。</p> : null}
      <details>
        <summary>查看技术详情</summary>
        <div>{reason}</div>
      </details>
    </HeaderPopover>
  );
}

export function CharacterPinSyncStatus({ problem, refresh }) {
  return problem?.personal ? (
    <RetryWarning label="角色置顶文件损坏" reason={problem.personal} refresh={refresh}
      description="未能读取或保存角色置顶。修复置顶文件后可立即重试。" />
  ) : null;
}

export default function PersonSyncStatus({ problem, refresh }) {
  return (
    <>
      {problem?.metadata ? (
        <RetryWarning label="人物资料异常" reason={problem.metadata} refresh={refresh}
          description="暂不合并人物别名，仍可按原署名浏览套图。" />
      ) : null}
      {problem?.personal ? (
        <RetryWarning label="人物置顶文件损坏" reason={problem.personal} refresh={refresh}
          description="未能读取或保存置顶。修复置顶文件后可立即重试。" />
      ) : null}
    </>
  );
}
