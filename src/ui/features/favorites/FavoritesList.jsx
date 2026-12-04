import React, { useLayoutEffect, useRef, useState } from 'react';
import useScrollMemory from '../../hooks/useScrollMemory';

const ROW_HEIGHT = 34;
const OVERSCAN = 6;

export default function FavoritesList({ items, columns, sort, onSort, jump, renderRow }) {
  const ref = useRef(null);
  const completedJump = useRef(null);
  useLayoutEffect(() => {
    if (jump?.focus) ref.current?.focus({ preventScroll: true });
  }, [jump]);
  const [height, setHeight] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const offsetForIndex = index => index * ROW_HEIGHT;

  useLayoutEffect(() => {
    const el = ref.current;
    const measure = () => setHeight(el.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const rememberScroll = useScrollMemory(ref, {
    slot: 'list', items, indexAtOffset: top => Math.floor(top / ROW_HEIGHT),
    offsetForIndex, ready: height > 0, onRestore: setScrollTop
  });

  useLayoutEffect(() => {
    if (!height || !jump || jump === completedJump.current) return;
    const el = ref.current;
    const top = offsetForIndex(jump.index);
    const rowBottom = top + ROW_HEIGHT;
    const visibleHeight = height - ROW_HEIGHT;
    el.scrollTop = Math.max(0, Math.min(top, Math.max(el.scrollTop, rowBottom - visibleHeight)));
    setScrollTop(el.scrollTop);
    completedJump.current = jump;
  }, [height, jump]);

  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const end = Math.min(items.length, Math.ceil((scrollTop + height) / ROW_HEIGHT) + OVERSCAN);
  return (
    <div ref={ref} className="fav-scroll fav-list" tabIndex={0} aria-label="收藏列表" onScroll={event => {
      setScrollTop(event.currentTarget.scrollTop);
      rememberScroll(event.currentTarget);
    }}>
      <div className="fav-list-head" role="row">
        {columns.map(({ field, label }) => field ? (
          <button key={field} className="list-head-cell" type="button" role="columnheader"
            aria-sort={field !== sort.field ? 'none' : sort.direction === 'asc' ? 'ascending' : 'descending'}
            onClick={() => onSort(field)}>
            {label}{field === sort.field ? <span className="list-head-arrow">{sort.direction === 'asc' ? '↑' : '↓'}</span> : null}
          </button>
        ) : <div key={label} role="columnheader">{label}</div>)}
        <div />
      </div>
      <div className="fav-list-body" style={{ height: items.length * ROW_HEIGHT }}>
        {items.slice(first, end).map((item, index) => renderRow(item, offsetForIndex(first + index)))}
      </div>
    </div>
  );
}
