import { PaneContext } from './usePaneLayout';
import { createContext, useContext, useLayoutEffect, useRef } from 'react';

// 由 App 按标签和页面持有并随标签会话持久化。
export const ScrollMemoryContext = createContext(null);
export const PagePreferencesContext = createContext(null);

/** 在虚拟列表完成测量和数据加载后恢复锚点，同时同步它的可视行计算。 */
export default function useScrollMemory(ref, {
  slot,
  items,
  preservePositionScope,
  indexAtOffset,
  offsetForIndex,
  ready,
  hasMore = false,
  onLoadMore,
  onRestore
}) {
  const paneId = useContext(PaneContext)?.id;
  const memory = useContext(ScrollMemoryContext);
  const pending = useRef(Boolean(memory?.[slot]));
  const latest = useRef(null);
  const requestedLength = useRef(-1);
  const previousList = useRef(null);

  const remember = (el, detail) => {
    if (!memory || !el || pending.current || items.length === 0) return;
    if (slot === 'grid' && detail?.cardId) {
      const cardIndex = items.findIndex(item => item.key === detail.cardId);
      if (cardIndex >= 0) detail.index = cardIndex;
    }
    const index = Math.min(items.length - 1, Math.max(0, indexAtOffset(el.scrollTop)));
    memory[slot] = {
      top: el.scrollTop,
      anchor: items[index].key,
      index,
      offset: el.scrollTop - offsetForIndex(index),
      count: items.length
    };
    memory.onChange?.();
  };
  latest.current = remember;

  useLayoutEffect(() => {
    pending.current = Boolean(memory?.[slot]);
    requestedLength.current = -1;
    const el = ref.current;
    if (el && !pending.current && el.scrollTop) {
      el.scrollTop = 0;
      onRestore(0);
    }
  }, [memory, slot]);

  useLayoutEffect(() => {
    if (preservePositionScope === undefined) return;
    const previous = previousList.current;
    previousList.current = { items, indexAtOffset, offsetForIndex, preservePositionScope };
    const el = ref.current;
    if (!el?.scrollTop || pending.current || !previous?.items.length || !items.length
      || previous.preservePositionScope !== preservePositionScope || previous.items === items) return;
    const oldIndex = Math.max(0, Math.min(previous.items.length - 1, previous.indexAtOffset(el.scrollTop)));
    const byKey = new Map(items.map((item, index) => [item.key, index]));
    let anchor = oldIndex;
    while (anchor < previous.items.length && !byKey.has(previous.items[anchor].key)) anchor++;
    if (anchor === previous.items.length) {
      anchor = oldIndex - 1;
      while (anchor >= 0 && !byKey.has(previous.items[anchor].key)) anchor--;
    }
    if (anchor < 0) return;
    const offset = el.scrollTop - previous.offsetForIndex(oldIndex);
    const top = offsetForIndex(byKey.get(previous.items[anchor].key)) + offset;
    el.scrollTop = Math.max(0, Math.min(top, el.scrollHeight - el.clientHeight));
    onRestore(el.scrollTop);
  });

  useLayoutEffect(() => {
    const el = ref.current;
    const saved = memory?.[slot];
    if (!pending.current || !saved || !el || !ready || items.length === 0) return;
    // 照片 IPC 单次最多返回 1000 张；达到旧范围之前不能按短列表恢复。
    if (items.length < saved.count && hasMore && onLoadMore) {
      if (requestedLength.current !== items.length) {
        requestedLength.current = items.length;
        onLoadMore();
      }
      return;
    }
    const found = items.findIndex((item) => item.key === saved.anchor);
    // 锚点被删时保留附近的序号；内容变短时由真实滚动范围截断。
    const index = found >= 0 ? found : Math.min(saved.index, items.length - 1);
    const card = slot === 'grid' ? memory.returnCard : null;
    const cardIndex = card ? items.findIndex(item => item.key === card.id) : -1;
    const oldCardOffset = Number.isSafeInteger(card?.index)
      ? offsetForIndex(card.index) - offsetForIndex(saved.index) : 0;
    const top = (cardIndex >= 0 ? offsetForIndex(cardIndex) - oldCardOffset : offsetForIndex(index)) + saved.offset;
    if (card) delete memory.returnCard;
    el.scrollTop = Math.max(0, Math.min(top, el.scrollHeight - el.clientHeight));
    pending.current = false;
    onRestore(el.scrollTop);
  });

  useLayoutEffect(() => {
    const el = ref.current;
    // Capture on shutdown while this DOM and its latest layout still exist.
    const capture = event => {
      if (!event?.detail?.paneId || event.detail.paneId === paneId) latest.current?.(el, event?.detail);
    };
    window.addEventListener('pav:capture-scroll', capture);
    return () => {
      capture();
      window.removeEventListener('pav:capture-scroll', capture);
    };
  }, [ref, paneId]);

  return remember;
}
