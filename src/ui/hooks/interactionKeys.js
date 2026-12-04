export const VIEWER_SELECTOR = '[data-viewer-dialog="true"]';
export const OVERLAY_SELECTOR = '[role="menu"], [role="dialog"], .header-popover-panel';

export function isEditable(target) {
  return Boolean(target?.isContentEditable
    || target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])'));
}

export function isKeyboardControl(target) {
  return Boolean(target?.closest?.('button, a[href], [role="button"]'));
}

export function isHandledKey(event) {
  return event.defaultPrevented || event.isComposing || event.keyCode === 229;
}

export function isPlainKey(event) {
  return !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
}

export function isTrashKey(event) {
  if (isPlainKey(event) && event.key === 'Delete') return true;
  return event.key === 'Backspace' && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
}

export function adjacentSetStep(event) {
  if (isPlainKey(event)) {
    const key = event.key.toLowerCase();
    if (key === 'a') return -1;
    if (key === 'd') return 1;
    return 0;
  }
  if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return 0;
  if (event.key === 'ArrowLeft') return -1;
  if (event.key === 'ArrowRight') return 1;
  return 0;
}
