import React, { useLayoutEffect, useRef } from 'react';
import { useUILayer } from '../hooks/useUILayers';

/**
 * 通用浮层菜单。anchor 是触发元素，用来定位；点击外部或 Esc 关闭。
 * items: [{ key, label, onSelect, danger, disabled }]
 */
export default function Menu({ open, anchor, point = null, items = [], onClose, label = '菜单' }) {
  const ref = useRef(null);
  const isTop = useUILayer('menu', { active: open, onClose });

  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    if (!open) return undefined;
    const menu = ref.current;
    const previous = document.activeElement;
    const enabledItems = () => [...menu.querySelectorAll('[role="menuitem"]:not(:disabled)')];
    (enabledItems()[0] || menu).focus({ preventScroll: true });

    const handlePointer = (event) => {
      if (!menu.contains(event.target)) closeRef.current?.();
    };
    const handleKey = (event) => {
      if (!isTop()) return;
      // Let the application own settings and window closing, even over a menu.
      if ((event.metaKey || event.ctrlKey) && !event.altKey
        && (event.key.toLowerCase() === 'w' || event.key === ','
          || (event.metaKey && event.ctrlKey && event.key.toLowerCase() === 'f'))) return;
      event.stopPropagation();
      if (event.isComposing) return;
      event.preventDefault();
      const items = enabledItems();
      const index = items.indexOf(document.activeElement);
      switch (event.key) {
        case 'Escape':
          closeRef.current?.();
          break;
        case 'ArrowDown':
          items[(index + 1) % items.length]?.focus();
          break;
        case 'ArrowUp':
          items[(index <= 0 ? items.length : index) - 1]?.focus();
          break;
        case 'Home':
          items[0]?.focus();
          break;
        case 'End':
          items[items.length - 1]?.focus();
          break;
        case 'Enter':
        case ' ':
          if (!event.repeat) items[index]?.click();
          break;
        default:
          break;
      }
    };
    document.addEventListener('mousedown', handlePointer, true);
    document.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('mousedown', handlePointer, true);
      document.removeEventListener('keydown', handleKey, true);
      const target = anchor?.isConnected && anchor.matches('button, a[href], [tabindex]') ? anchor : previous;
      if (target?.isConnected && (menu.contains(document.activeElement) || document.activeElement === document.body)) {
        target.focus({ preventScroll: true });
      }
    };
  }, [open, anchor, isTop]);

  if (!open) return null;

  const rect = anchor?.getBoundingClientRect?.();
  const width = 220;
  const estimatedHeight = Math.max(48, items.length * 34 + 12);
  const rawLeft = point ? point.x : (rect ? rect.left : 16);
  const rawTop = point ? point.y : (rect ? rect.bottom + 6 : 16);
  const left = Math.min(Math.max(8, rawLeft), Math.max(8, window.innerWidth - width - 8));
  const top = Math.min(Math.max(8, rawTop), Math.max(8, window.innerHeight - estimatedHeight - 8));

  return (
    <div
      ref={ref}
      className="menu"
      role="menu"
      tabIndex={-1}
      aria-label={label}
      style={{ left, top, width }}
    >
      {items.map((item) => (
        <button
          key={item.key}
          className={`menu-item${item.danger ? ' danger' : ''}`}
          type="button"
          role="menuitem"
          tabIndex={-1}
          disabled={item.disabled}
          onClick={() => {
            onClose?.();
            item.onSelect?.();
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
