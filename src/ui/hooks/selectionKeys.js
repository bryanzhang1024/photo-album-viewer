export function ignoreSelectionKey(event) {
  const target = event.target;
  return event.metaKey || event.ctrlKey || event.altKey
    || target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable;
}

/** Handle keys shared by list/grid pages; the page owns opening, scrolling and album changes. */
export function handleSelectionKey(event, { keys, selectedKey, onSelect, onOpen, onNavigate, horizontalAction }) {
  const { key } = event;
  if (key === 'Enter') {
    if (selectedKey) onOpen(selectedKey);
    return true;
  }

  const horizontal = key === 'ArrowLeft' || key === 'ArrowRight';
  const up = key === 'ArrowUp';
  const home = key === 'Home';
  const end = key === 'End';
  if (!horizontal && !up && !home && !end && key !== 'ArrowDown') return false;

  onNavigate?.();
  const step = up || key === 'ArrowLeft' ? -1 : 1;
  if (horizontal && horizontalAction?.(step, event)) return true;

  event.preventDefault();
  const last = keys.length - 1;
  if (last < 0) return true;
  let next = end ? last : 0;
  if (!home && !end) {
    const current = keys.indexOf(selectedKey);
    const firstStep = step > 0 ? 0 : last;
    next = current < 0 ? firstStep : Math.min(last, Math.max(0, current + step));
  }
  onSelect(keys[next], next);
  return true;
}
