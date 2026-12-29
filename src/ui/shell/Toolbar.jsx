import React, { useRef } from 'react';
import { SidebarIcon, ChevronLeftIcon, ChevronRightIcon, RefreshIcon, SplitPaneIcon } from '../icons';

/**
 * 窗口工具栏：侧栏开关、前进后退、拖拽留白。
 * macOS 上左侧给红绿灯留出拖拽区；工具栏本身是窗口拖拽区。
 */
export default function Toolbar({
  sidebarCollapsed,
  sidebarToggleLabel,
  sidebarToggleRef,
  onToggleSidebar,
  onBack,
  onForward,
  onBackLongPress,
  split = false,
  onToggleSplit,
  onRefresh,
  canRefresh = false,
  canGoBack = false,
  canGoForward = false,
  right = null
}) {
  const holdTimer = useRef(null);
  const longPressed = useRef(false);
  const startHold = (event) => {
    if (!onBackLongPress || !canGoBack) return;
    const anchor = event.currentTarget;
    longPressed.current = false;
    holdTimer.current = setTimeout(() => {
      longPressed.current = true;
      onBackLongPress(anchor);
    }, 500);
  };
  const cancelHold = () => {
    if (holdTimer.current) clearTimeout(holdTimer.current);
    holdTimer.current = null;
  };
  const isMac = window.electronAPI?.platform === 'darwin';
  return (
    <header
      className="toolbar"
      aria-label="窗口工具栏"
      style={isMac ? undefined : { paddingLeft: 8 }}
    >
      <button
        className="icon-button"
        type="button"
        ref={sidebarToggleRef}
        aria-label={sidebarToggleLabel || (sidebarCollapsed ? '显示侧栏' : '隐藏侧栏')}
        title={sidebarToggleLabel}
        aria-pressed={!sidebarCollapsed}
        onClick={onToggleSidebar}
      >
        <SidebarIcon />
      </button>
      <button
        className="icon-button"
        type="button"
        aria-label="后退"
        disabled={!canGoBack}
        onPointerDown={startHold}
        onPointerUp={cancelHold}
        onPointerLeave={cancelHold}
        onClick={() => {
          if (longPressed.current) {
            longPressed.current = false;
            return;
          }
          onBack();
        }}
      >
        <ChevronLeftIcon />
      </button>
      <button className="icon-button" type="button" aria-label="前进" disabled={!canGoForward} onClick={onForward}>
        <ChevronRightIcon />
      </button>
      {onRefresh ? (
        <button className="icon-button" type="button" aria-label="刷新当前窗格" title="刷新当前窗格"
          disabled={!canRefresh} onClick={onRefresh}>
          <RefreshIcon />
        </button>
      ) : null}
      {onToggleSplit ? (
        <button className="icon-button" type="button" aria-label={split ? '收起分屏' : '开启分屏'}
          title={split ? '收起分屏' : '开启分屏'} aria-pressed={split} onClick={onToggleSplit}>
          <SplitPaneIcon />
        </button>
      ) : null}
      {right ? <div className="toolbar-right">{right}</div> : null}
    </header>
  );
}
