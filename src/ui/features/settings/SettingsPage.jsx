import React, { useEffect, useState } from 'react';
import { CHANNELS, invoke } from '../../data/ipc';
import { toggleWindowFullscreen } from '../../data/window';
import { isHandledKey } from '../../hooks/interactionKeys';
import {
  saveSettings, getCacheStats, clearThumbnailCache, formatBytes
} from '../../data/settings';
import useSettings from '../../hooks/useSettings';
import useAppTheme from '../../hooks/useAppTheme';
import { getStatus, refresh } from '../../data/cos';
import { HELP_GROUPS, helpRowsFor } from '../../data/shortcuts';
import './settings.css';

const TABS = ['通用', '浏览', '缓存', '图库', '快捷键'];

function Row({ label, children, hint }) {
  return (
    <div className="set-row">
      <span className="set-label">{label}</span>
      {children}
      {hint ? <span className="set-hint">{hint}</span> : null}
    </div>
  );
}

function Segmented({ value, options, onChange }) {
  return (
    <span className="seg-sm">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className={value === option.value ? 'on' : ''}
          onClick={() => onChange(option.value)}
        >{option.label}</button>
      ))}
    </span>
  );
}

function Switch({ label, checked, onChange }) {
  return (
    <button
      type="button"
      className={`switch${checked ? ' on' : ''}`}
      aria-label={label}
      aria-pressed={checked}
      onClick={() => onChange(!checked)}
    ><i /></button>
  );
}

/** 独立的设置窗口（760×560），读写与旧界面同一份设置。 */
export default function SettingsPage() {
  const [tab, setTab] = useState(() => (
    new URLSearchParams(window.location.hash.split('?')[1]).get('tab') === 'shortcuts' ? 4 : 0
  ));
  const settings = useSettings();
  const [readResult, setReadResult] = useState(null);
  const [readAttempt, setReadAttempt] = useState(0);
  const [operation, setOperation] = useState(null);
  const [actionError, setActionError] = useState(null);

  const update = (key, value) => {
    saveSettings({ [key]: value });
  };

  useEffect(() => {
    const api = window.electronAPI;
    if (typeof api?.on !== 'function') return undefined;
    const onCommand = (payload) => {
      const command = payload?.command;
      if (command === 'close-window' || command === 'close-tab') window.close();
      if (command === 'show-shortcuts') setTab(4);
      if (command === 'copy') document.execCommand?.('copy');
    };
    const off = api.on(CHANNELS.MENU_COMMAND, onCommand);
    invoke(CHANNELS.UPDATE_APP_MENU, { kind: 'settings' }).catch(() => {});
    return () => {
      if (typeof off === 'function') off();
      else api.removeListener?.(CHANNELS.MENU_COMMAND, onCommand);
    };
  }, []);

  useAppTheme(settings.theme);

  useEffect(() => {
    const onKey = (event) => {
      if (isHandledKey(event) || event.altKey) return;
      const key = event.key.toLowerCase();
      if ((event.metaKey || event.ctrlKey) && key === 'w') {
        event.preventDefault();
        if (!event.repeat) window.close();
      } else if (event.metaKey && event.ctrlKey && !event.shiftKey && key === 'f') {
        event.preventDefault();
        if (!event.repeat) toggleWindowFullscreen();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (tab !== 2 && tab !== 3) return undefined;
    let active = true;
    const read = tab === 2 ? getCacheStats : getStatus;
    read().then(value => {
      if (!(tab === 2 ? value?.thumbnailService?.disk : (value?.summary || value?.configError))) {
        throw new Error('Missing status response');
      }
      if (active) setReadResult({ tab, readAttempt, value });
    }).catch(() => {
      if (active) setReadResult({ tab, readAttempt, failed: true });
    });
    return () => { active = false; };
  }, [tab, readAttempt]);

  const current = readResult?.tab === tab && readResult.readAttempt === readAttempt ? readResult : null;
  const disk = tab === 2 ? current?.value?.thumbnailService.disk : null;
  const cosStatus = tab === 3 ? current?.value : null;
  const readMessage = current?.failed ? '读取失败' : '读取中…';
  let diskMessage = readMessage;
  if (disk?.status === 'error') {
    diskMessage = '读取失败';
  } else if (disk) {
    const total = `${formatBytes(disk.size)} · ${Number(disk.count).toLocaleString('zh-CN')} 项`;
    diskMessage = disk.status !== 'partial' ? total
      : disk.count > 0 ? `部分可读：${total}` : '部分可读，统计不完整';
  }
  const reread = () => setReadAttempt(attempt => attempt + 1);

  async function runOperation(action, failure) {
    setOperation(tab);
    setActionError(null);
    try {
      await action();
      reread();
    } catch {
      setActionError({ tab, message: failure });
    } finally {
      setOperation(null);
    }
  }

  function clearCache() {
    return runOperation(async () => {
      const { partial, deletedCount, failedCount } = await clearThumbnailCache();
      if (partial) {
        setActionError({ tab, message: `已清除 ${deletedCount} 项，另有 ${failedCount} 项未能删除。` });
      }
    }, '未能清除缓存，请重试。');
  }

  return (
    <div className="settings-window">
      <header className="settings-title">设置</header>
      <div className="settings-tabs">
        {TABS.map((label, index) => (
          <button
            key={label}
            type="button"
            className={`settings-tab${tab === index ? ' on' : ''}`}
            onClick={() => setTab(index)}
          >{label}</button>
        ))}
      </div>
      <div className="settings-body">
        {tab === 0 ? (
          <>
            <div className="set-title">外观</div>
            <Row label="主题">
              <Segmented
                value={settings.theme}
                options={[{ value: 'auto', label: '跟随系统' }, { value: 'dark', label: '暗色' }, { value: 'light', label: '浅色' }]}
                onChange={(value) => update('theme', value)}
              />
            </Row>
            <Row label="默认视图">
              <Segmented
                value={settings.defaultViewMode}
                options={[{ value: 'grid', label: '网格' }, { value: 'list', label: '列表' }]}
                onChange={(value) => update('defaultViewMode', value)}
              />
            </Row>
            <Row label="显示文件名">
              <Switch checked={settings.showFilename} onChange={(value) => update('showFilename', value)} />
            </Row>
            <div className="set-title" style={{ marginTop: 18 }}>查看器</div>
            <Row label="默认双页查看">
              <Switch checked={settings.defaultDualPageViewer} onChange={(value) => update('defaultDualPageViewer', value)} />
            </Row>
            <Row label="自动旋转竖图">
              <Switch checked={settings.autoRotateVerticalImages} onChange={(value) => update('autoRotateVerticalImages', value)} />
            </Row>

          </>
        ) : null}

        {tab === 1 ? (
          <>
            <div className="set-title">文件夹浏览</div>
            <Row label="排序方式" hint="文件夹置顶时文件夹始终在前；混排只在按名称/日期排序时生效">
              <select
                className="ctrl-select"
                value={settings.homeSortGrouping}
                onChange={(event) => update('homeSortGrouping', event.target.value)}
              >
                <option value="grouped">文件夹置顶</option>
                <option value="mixed">按名称混排</option>
              </select>
            </Row>
            <Row label="红心文件夹置顶" hint="已收藏的文件夹优先排在前面，各自仍按当前排序方式排列">
              <Switch
                label="红心文件夹置顶"
                checked={settings.pinFavoriteFolders}
                onChange={(value) => update('pinFavoriteFolders', value)}
              />
            </Row>
            <Row label="封面">
              <select
                className="ctrl-select"
                value={settings.folderCoverMode}
                onChange={(event) => update('folderCoverMode', event.target.value)}
              >
                <option value="auto">有子文件夹时显示拼图</option>
                <option value="collage">总是拼贴</option>
                <option value="single">总是单图</option>
              </select>
            </Row>
            <div className="set-row block">
              <span>每个文件夹分别记住视图与排序</span>
              <div className="set-sub">默认开启；在页面里切换视图或排序会自动记住。</div>
            </div>
          </>
        ) : null}

        {tab === 2 ? (
          <>
            <div className="set-title">缓存</div>
            <Row label="缩略图缓存">
              <span className="set-value">
                {diskMessage}
              </span>
            </Row>
            <Row label="清理缓存">
              <button
                className="btn-ghost"
                type="button"
                disabled={operation !== null}
                onClick={clearCache}
              >清除缩略图缓存</button>
            </Row>
            <Row label="刷新统计">
              <button className="btn-ghost" type="button" onClick={reread} disabled={!current || operation !== null}>重新读取</button>
            </Row>
            <div className="set-row block">
              <span>清理缓存不会影响收藏与图库。</span>
            </div>
          </>
        ) : null}

        {tab === 4 ? (
          <>
            {HELP_GROUPS.map((group) => (
              <div key={group.title} className="set-group">
                <div className="set-title">{group.title}</div>
                <table className="shortcut-table">
                  <tbody>
                    {helpRowsFor(group).map((row) => (
                      <tr key={`${group.title}-${row.keys}-${row.label}`}>
                        <th scope="row">{row.keys}</th>
                        <td>{row.label}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
          </>
        ) : null}

        {tab === 3 ? <div className="set-title">Cos 图库</div> : null}
        {tab === 3 && cosStatus?.configError ? (
          <p className="set-error" role="alert">{cosStatus.configError}</p>
        ) : null}
        {tab === 3 && !cosStatus?.configError ? (
          <>
            <Row label="图库状态">
              <span className="set-value">
                {cosStatus?.summary
                  ? `${Number(cosStatus.summary.setCount).toLocaleString('zh-CN')} 套 · ${Number(cosStatus.summary.characterCount).toLocaleString('zh-CN')} 角色 · ${Number(cosStatus.summary.coserCount).toLocaleString('zh-CN')} 署名`
                  : readMessage}
              </span>
            </Row>
            {current?.failed ? <Row label="读取状态">
              <button className="btn-ghost" type="button" onClick={reread}>重新读取</button>
            </Row> : null}
            <Row label="更新套图">
              <button
                className="btn-ghost"
                type="button"
                disabled={operation !== null}
                onClick={() => runOperation(refresh, '未能刷新图库，请重试。')}
              >{operation === 3 ? '正在查找套图…' : '刷新图库'}</button>
            </Row>
            <div className="set-title" style={{ marginTop: 18 }}>图库位置</div>
            {(cosStatus?.roots || []).map((root) => (
              <Row key={root.id} label={root.label}>
                <span className={`set-value ${root.status === 'online' ? 'ok' : 'offline'}`}>
                  {root.status === 'online' ? '在线' : '离线'}
                </span>
              </Row>
            ))}
            <div className="set-row block">
              <span>从「全部作品」「按角色」或「按署名」页的「图库状态」添加或移除文件夹。</span>
            </div>
          </>
        ) : null}
        {actionError?.tab === tab ? <p className="set-error" role="status">{actionError.message}</p> : null}
      </div>
    </div>
  );
}
