import { useHasOverlay } from '../hooks/useUILayers';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isHandledKey } from '../hooks/interactionKeys';
import useScrollMemory from '../hooks/useScrollMemory';
import './card.css';
import { getCurrentThumbnailMaxEdge } from '../../common/thumbnail-resolution';

const PAD_X = 22;
const PAD_TOP = 16;
const BOX_DRAG_THRESHOLD = 4;
// 离底部还有这么多像素就请求下一页，避免滚到底才开始等
const LOAD_MORE_AHEAD = 600;

/**
 * 共用窗口化网格：只渲染可视行。
 *
 * items 由调用方给（目录快照或 Cos 分页结果）；分页来源传 hasMore / loadingMore /
 * onLoadMore，滚到接近底部时自动请求下一页，因此 Cos 页不再需要单独的加载提示条。
 */
export default function VirtualGrid({
  items,
  minItemWidth = 148,
  gapX = 14,
  gapY = 16,
  textHeight = 62,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  onIdlePrefetch,
  selection = null,
  scrollToIndex = null,
  onColumnsChange,
  onWheel,
  preservePositionScope = null,
  renderItem
}) {
  const hasOverlay = useHasOverlay();
  const ref = useRef(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [scrollTop, setScrollTop] = useState(0);
  const [fastScrolling, setFastScrolling] = useState(false);
  const fastScrollingRef = useRef(false);
  const fastScrollTimer = useRef(null);
  const idlePrefetchTimer = useRef(null);
  const prefetchCancel = useRef(null);
  const scrollDirection = useRef(1);
  const lastScroll = useRef({ top: 0, time: 0 });
  const scrollFrame = useRef(null);
  const loadRequested = useRef(false);
  const drag = useRef(null);
  const blockNativeDrag = useRef(false);
  const suppressClick = useRef(false);
  const [selectionBox, setSelectionBox] = useState(null);

  useLayoutEffect(() => () => {
    if (fastScrollTimer.current !== null) clearTimeout(fastScrollTimer.current);
    if (scrollFrame.current !== null) {
      cancelAnimationFrame(scrollFrame.current);
      scrollFrame.current = null;
    }
    if (idlePrefetchTimer.current !== null) clearTimeout(idlePrefetchTimer.current);
    prefetchCancel.current?.();
    prefetchCancel.current = null;
  }, []);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const innerWidth = Math.max(0, size.w - PAD_X * 2);
  const columns = Math.max(2, Math.floor((innerWidth + gapX) / (minItemWidth + gapX)));
  useLayoutEffect(() => { onColumnsChange?.(columns); }, [columns, onColumnsChange]);
  const itemWidth = columns > 0 ? Math.max(0, (innerWidth - gapX * (columns - 1)) / columns) : minItemWidth;
  const coverHeight = (itemWidth * 4) / 3;
  const rowHeight = coverHeight + textHeight + gapY;
  const rows = Math.ceil(items.length / columns);
  const rowStart = row => row * columns;
  const rowEnd = row => Math.min(rowStart(row) + columns, items.length);
  const rowForIndex = index => Math.floor(index / columns);
  const rowTop = row => PAD_TOP + row * rowHeight;
  const rowAtOffset = top => Math.max(0, Math.floor((top - PAD_TOP) / rowHeight));
  const totalHeight = rows * rowHeight + PAD_TOP;
  const previousPosition = useRef(null);
  useLayoutEffect(() => {
    const previous = previousPosition.current;
    previousPosition.current = { items, scope: preservePositionScope, columns, rowHeight };
    const el = ref.current;
    if (!previous || !el || previous.scope !== preservePositionScope) return;
    const reflowed = previous.columns !== columns || previous.rowHeight !== rowHeight;
    const itemsChanged = preservePositionScope !== null && previous.items !== items;
    if (!reflowed && !itemsChanged) return;
    const currentTop = scrollFrame.current === null ? scrollTop : el.scrollTop;
    if (!currentTop || !previous.items.length || !items.length) return;

    const indices = new Map(items.map((item, index) => [item.key, index]));
    const previousRow = Math.max(0, Math.floor((currentTop - PAD_TOP) / previous.rowHeight));
    const first = Math.min(previous.items.length - 1, previousRow * previous.columns);
    let anchor = first;
    while (anchor < previous.items.length && !indices.has(previous.items[anchor].key)) anchor++;
    if (anchor === previous.items.length) {
      anchor = first - 1;
      while (anchor >= 0 && !indices.has(previous.items[anchor].key)) anchor--;
    }
    if (anchor < 0) return;

    const index = indices.get(previous.items[anchor].key);
    const offset = currentTop - (PAD_TOP + previousRow * previous.rowHeight);
    // Keep the old leading item visible even when a wider grid changes its row.

    const top = rowTop(rowForIndex(index)) + Math.min(offset, rowHeight - 1);
    el.scrollTop = Math.max(0, Math.min(top, el.scrollHeight - el.clientHeight));
    setScrollTop(el.scrollTop);
  }, [items, preservePositionScope, scrollTop, columns, rowHeight]);
  const completedJump = useRef(null);
  useLayoutEffect(() => {
    if (scrollToIndex?.focus) ref.current?.focus({ preventScroll: true });
  }, [scrollToIndex]);
  useEffect(() => {
    const target = typeof scrollToIndex === 'object' ? scrollToIndex?.index : scrollToIndex;
    if (!Number.isInteger(target) || target < 0 || completedJump.current === scrollToIndex || !size.w) return;
    if (target >= items.length && hasMore) {
      if (!loadingMore) onLoadMore?.();
      return;
    }
    if (target >= items.length && scrollToIndex?.align === 'nearest') return;
    const el = ref.current;
    if (!el) return;
    const top = Math.max(0, rowTop(rowForIndex(Math.min(target, items.length - 1))));
    let nextTop = top;
    if (scrollToIndex?.align === 'nearest') {
      const bottom = top + rowHeight - gapY;
      if (scrollToIndex.preserveIfVisible && bottom > el.scrollTop && top < el.scrollTop + el.clientHeight) {
        nextTop = el.scrollTop;
      } else if (top >= el.scrollTop) {
        nextTop = Math.max(el.scrollTop, Math.min(top, bottom - el.clientHeight));
      }
    }
    el.scrollTop = Math.max(0, Math.min(nextTop, el.scrollHeight - el.clientHeight));
    setScrollTop(el.scrollTop);
    completedJump.current = scrollToIndex;
  }, [scrollToIndex, items.length, hasMore, loadingMore, size.w, size.h, columns, rowHeight, onLoadMore]);

  const rememberScroll = useScrollMemory(ref, {
    slot: 'grid', items,
    indexAtOffset: (top) => rowStart(rowAtOffset(top)),
    offsetForIndex: (index) => rowTop(rowForIndex(index)),
    ready: size.w > 0 && size.h > 0 && !loadingMore,
    hasMore, onLoadMore,
    onRestore: setScrollTop
  });

  const updateSelectionBox = () => {
    const active = drag.current;
    if (!active?.moved || active.cancelled || !selection) return;
    const el = ref.current;
    const bounds = el.getBoundingClientRect();
    const x = Math.max(0, Math.min(el.clientWidth, active.clientX - bounds.left));
    const y = Math.max(0, Math.min(el.clientHeight, active.clientY - bounds.top)) + el.scrollTop;
    const box = {
      left: Math.min(active.startX, x), top: Math.min(active.startY, y),
      width: Math.abs(x - active.startX), height: Math.abs(y - active.startY)
    };
    setSelectionBox(box);
    const keys = [];
    const startRow = rowAtOffset(box.top);
    const endRow = Math.min(rows - 1, rowAtOffset(box.top + box.height));
    for (let row = startRow; row <= endRow; row++) {
      const start = rowStart(row);
      const end = rowEnd(row);
      const top = rowTop(row);
      for (let column = 0; start + column < end; column++) {
        const item = items[start + column];
        if (!item || !selection.selectableKeys.has(item.key)) continue;
        const left = PAD_X + column * (itemWidth + gapX);
        if (left < box.left + box.width && left + itemWidth > box.left
          && top < box.top + box.height && top + rowHeight - gapY > box.top) keys.push(item.key);
      }
    }
    selection.setBoxSelection(keys, active.previousSelection);
  };

  const gestureActions = useRef(null);
  useLayoutEffect(() => {
    gestureActions.current = { updateSelectionBox, restoreBoxSelection: selection?.restoreBoxSelection };
  });
  const selectionScope = selection?.scopeKey;
  const canSelect = Boolean(selection);
  useLayoutEffect(() => {
    if (!canSelect) return undefined;
    setSelectionBox(null);
    const move = event => {
      const active = drag.current;
      if (!active || active.cancelled || active.pointerId !== event.pointerId) return;
      active.clientX = event.clientX;
      active.clientY = event.clientY;
      if (!active.moved && Math.hypot(event.clientX - active.downX, event.clientY - active.downY) <= BOX_DRAG_THRESHOLD) return;
      active.moved = true;
      gestureActions.current.updateSelectionBox();
    };
    const finish = (suppress = false) => {
      if (drag.current) {
        suppressClick.current = suppress && drag.current.moved;
        drag.current = null;
        setSelectionBox(null);
      }
      blockNativeDrag.current = false;
    };
    const release = event => {
      if (event.isPrimary === false) return;
      if (!drag.current || drag.current.pointerId === event.pointerId) finish(event.type === 'pointerup');
    };
    const resetClick = () => { suppressClick.current = false; };
    const onKeyDown = event => {
      resetClick();
      const active = drag.current;
      if (event.key !== 'Escape' || !active?.moved || active.cancelled
        || isHandledKey(event) || hasOverlay()) return;
      event.preventDefault();
      event.stopPropagation();
      active.cancelled = true;
      gestureActions.current.restoreBoxSelection(active.previousSelection);
      setSelectionBox(null);
    };
    const guardClick = event => {
      if (!suppressClick.current) return;
      resetClick();
      event.preventDefault();
      event.stopPropagation();
    };
    const blur = () => finish();
    // Capturing the pointer on the grid would retarget ordinary card clicks.
    // Window listeners keep tracking outside the grid without changing the click target.
    window.addEventListener('pointerdown', resetClick, true);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('click', guardClick, true);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('pointerdown', resetClick, true);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('click', guardClick, true);
      window.removeEventListener('blur', blur);
      drag.current = null;
      blockNativeDrag.current = false;
      resetClick();
    };
  }, [canSelect, selectionScope, hasOverlay]);

  const firstRow = Math.max(0, rowAtOffset(scrollTop) - 2);
  const lastRow = Math.min(rows, rowAtOffset(scrollTop + size.h) + 3);

  const maybeLoadMore = useCallback(() => {
    if (!hasMore || loadingMore || loadRequested.current) return;
    if (typeof onLoadMore !== 'function') return;
    const el = ref.current;
    if (!el || el.clientHeight === 0) return; // 还没测量（jsdom / 首帧）时不做自动加载
    if (el.scrollHeight - el.scrollTop - el.clientHeight < LOAD_MORE_AHEAD) {
      loadRequested.current = true;
      onLoadMore();
    }
  }, [hasMore, loadingMore, onLoadMore]);

  const cancelIdlePrefetch = useCallback(() => {
    if (idlePrefetchTimer.current !== null) {
      clearTimeout(idlePrefetchTimer.current);
      idlePrefetchTimer.current = null;
    }
    prefetchCancel.current?.();
    prefetchCancel.current = null;
  }, []);

  const scheduleIdlePrefetch = useCallback(() => {
    cancelIdlePrefetch();
    if (typeof onIdlePrefetch !== 'function') return;
    idlePrefetchTimer.current = setTimeout(() => {
      idlePrefetchTimer.current = null;
      const el = ref.current;
      if (!el || el.clientHeight === 0 || !items.length || fastScrollingRef.current || !columns || !rowHeight) return;
      const visibleFirst = rowAtOffset(el.scrollTop);
      const visibleLast = rowAtOffset(el.scrollTop + el.clientHeight);
      const screenItems = Math.max(columns, Math.ceil(el.clientHeight / rowHeight) * columns);
      const count = Math.min(120, screenItems * 2);
      let slice;
      if (scrollDirection.current >= 0) {
        const start = Math.min(items.length, rowEnd(visibleLast));
        slice = items.slice(start, start + count);
      } else {
        const end = Math.max(0, rowStart(visibleFirst));
        slice = items.slice(Math.max(0, end - count), end);
      }
      if (!slice.length) return;
      const maxEdge = getCurrentThumbnailMaxEdge(itemWidth, coverHeight);
      const cancel = onIdlePrefetch(slice, maxEdge);
      if (typeof cancel === 'function') prefetchCancel.current = cancel;
    }, 250);
  }, [cancelIdlePrefetch, onIdlePrefetch, items, columns, rowHeight, itemWidth, coverHeight]);

  useEffect(() => {
    scheduleIdlePrefetch();
    return cancelIdlePrefetch;
  }, [scheduleIdlePrefetch, cancelIdlePrefetch, items, preservePositionScope, onIdlePrefetch]);

  // 每次有数据进来或加载结束，允许下一次请求，避免一次滚动里重复触发
  useEffect(() => {
    loadRequested.current = false;
  }, [items.length, loadingMore]);

  // 首屏内容不足一屏时也要能继续加载
  useEffect(() => {
    maybeLoadMore();
  }, [items.length, size.w, size.h, maybeLoadMore]);

  const visible = [];
  for (let row = firstRow; row < lastRow; row += 1) {
    const start = rowStart(row);
    const end = rowEnd(row);
    const slice = items.slice(start, end);
    visible.push(
      <div
        key={row}
        className="vg-row"
        style={{
          top: rowTop(row),
          gridTemplateColumns: `repeat(${columns}, ${itemWidth}px)`,
          columnGap: gapX
        }}
      >
        {slice.map((item, index) => {
          const rowIsVisible = row >= rowAtOffset(scrollTop) && row <= rowAtOffset(scrollTop + size.h);
          return renderItem(item, itemWidth, coverHeight, start + index, {
            priority: rowIsVisible ? 0 : 1,
            fastScrolling: fastScrollingRef.current,
            maxEdge: getCurrentThumbnailMaxEdge(itemWidth, coverHeight)
          });
        })}
      </div>
    );
  }

  return (
    <div
      ref={ref}
      className={`folder-scroll${selection ? ' image-selection-grid' : ''}`}
      tabIndex={0}
      aria-label="文件网格"
      onWheel={onWheel}
      onPointerDown={event => {
        if (!selection || event.isPrimary === false) return;
        const target = event.target;
        blockNativeDrag.current = event.button !== 0 || event.ctrlKey || Boolean(target.closest?.('button'));
        if (blockNativeDrag.current) return;
        const el = event.currentTarget;
        el.focus({ preventScroll: true });
        const cover = target.closest?.('.grid-card-cover');
        const card = cover?.closest('.grid-card');
        if (cover?.draggable && (!event.metaKey || card?.classList.contains('selected'))) return;
        if (cover && selection.selectedKeys.has(card?.dataset.key)) return;
        event.preventDefault();
        const bounds = el.getBoundingClientRect();
        drag.current = {
          pointerId: event.pointerId,
          downX: event.clientX, downY: event.clientY,
          startX: event.clientX - bounds.left, startY: event.clientY - bounds.top + el.scrollTop,
          previousSelection: selection.captureBoxSelection(event.metaKey),
          moved: false,
          cancelled: false
        };
      }}
      onDragStartCapture={event => {
        if (event.target.closest?.('.original-drag-handle')) return;
        if (blockNativeDrag.current || drag.current) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onClickCapture={event => {
        if (!event.metaKey && !event.shiftKey && !event.target.closest?.('.grid-card')) selection?.clear();
      }}
      onScroll={(event) => {
        const now = performance.now();
        const signedDelta = event.currentTarget.scrollTop - lastScroll.current.top;
        if (signedDelta) scrollDirection.current = signedDelta > 0 ? 1 : -1;
        const delta = Math.abs(event.currentTarget.scrollTop - lastScroll.current.top);
        const elapsed = now - lastScroll.current.time;
        lastScroll.current = { top: event.currentTarget.scrollTop, time: now };
        if (delta > 24 && elapsed < 120) {
          fastScrollingRef.current = true;
          if (fastScrollTimer.current !== null) clearTimeout(fastScrollTimer.current);
          fastScrollTimer.current = setTimeout(() => { fastScrollTimer.current = null; fastScrollingRef.current = false; setFastScrolling(value => !value); }, 85);
        }
        updateSelectionBox();
        if (scrollFrame.current === null) {
          scrollFrame.current = requestAnimationFrame(() => {
            scrollFrame.current = null;
            // A jump or an anchor restore may have changed the DOM since the scroll event.
            if (ref.current) setScrollTop(ref.current.scrollTop);
          });
        }
        rememberScroll(event.currentTarget);
        maybeLoadMore();
        scheduleIdlePrefetch();
      }}
    >
      <div className="folder-scroll-inner" style={{ height: totalHeight, paddingLeft: PAD_X, paddingRight: PAD_X }}>
        {visible}
      </div>
      {selectionBox ? <div className="grid-selection-box" aria-hidden="true" style={selectionBox} /> : null}
    </div>
  );
}
