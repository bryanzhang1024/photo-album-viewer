import { useCallback } from 'react';
import { gridRows } from '../components/gridRows';
import { useHasOverlay } from './useUILayers';
import { isEditable, isHandledKey, isKeyboardControl, isPlainKey } from './interactionKeys';

export function useIgnoreSelectionKey() {
  const hasOverlay = useHasOverlay();
  return useCallback(event => isHandledKey(event) || isEditable(event.target)
    || isEditable(document.activeElement) || hasOverlay(), [hasOverlay]);
}

/** The page owns opening and scrolling; vertical moves use the rendered column count. */
export function handleSelectionKey(event, { keys, columns = 1, sectionIndex, selectedKey, onSelect, onOpen, onPreview, onNavigate }) {
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  const { key } = event;
  if (key === 'Enter' || key === ' ') {
    if (!isPlainKey(event) || !selectedKey || event.repeat
      || isKeyboardControl(event.target) || isKeyboardControl(document.activeElement)) return false;
    if (key === 'Enter') onOpen(selectedKey);
    else if (onPreview) onPreview(selectedKey);
    return true;
  }

  const horizontal = key === 'ArrowLeft' || key === 'ArrowRight';
  const up = key === 'ArrowUp';
  const home = key === 'Home';
  const end = key === 'End';
  if (!horizontal && !up && !home && !end && key !== 'ArrowDown') return false;

  onNavigate?.();
  const step = (up || key === 'ArrowLeft' ? -1 : 1) * (horizontal ? 1 : columns);
  event.preventDefault();
  const last = keys.length - 1;
  if (last < 0) return true;
  let next = end ? last : 0;
  if (!home && !end) {
    const current = keys.indexOf(selectedKey);
    next = current < 0 ? (step > 0 ? 0 : last) : Math.min(last, Math.max(0, current + step));
    if (current >= 0 && !horizontal && sectionIndex != null) {
      const { rows, rowStart, rowEnd, rowForIndex } = gridRows(keys.length, columns, sectionIndex);
      const row = rowForIndex(current);
      const targetRow = row + (up ? -1 : 1);
      next = targetRow < 0 || targetRow >= rows
        ? current
        : Math.min(rowEnd(targetRow) - 1, rowStart(targetRow) + current - rowStart(row));
    }
  }
  onSelect(keys[next], next);
  return true;
}
