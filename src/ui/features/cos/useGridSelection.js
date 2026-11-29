import { useEffect, useMemo, useState } from 'react';
import { handleSelectionKey, ignoreSelectionKey } from '../../hooks/selectionKeys';

/**
 * 网格键盘导航：与文件夹页一致——↑↓←→ 移动选中、Home/End 首尾、Enter 打开。
 * 网格点击仍然直接打开；选中态只服务键盘，不改变鼠标习惯。
 * Esc 不在本 hook 处理：由 App 的层级入口统一退层（选中随换页消失）。
 */
export default function useGridSelection({ items = [], onOpen, horizontalAction, onNavigate, enabled = true }) {
  const [selectedKey, setSelectedKey] = useState('');
  const keys = useMemo(() => items.map((item) => item.key), [items]);

  // 数据刷新/翻页后，选中项还在就保留，不在了就清掉
  useEffect(() => {
    if (!selectedKey) return;
    if (!keys.includes(selectedKey)) setSelectedKey('');
  }, [keys, selectedKey]);

  useEffect(() => {
    if (!enabled) return undefined;
    const onKey = (event) => {
      if (document.querySelector('[role="dialog"]') || ignoreSelectionKey(event)) return;
      handleSelectionKey(event, {
        keys,
        selectedKey,
        onNavigate,
        onSelect: (key) => setSelectedKey(key),
        onOpen: (key) => {
          const item = items.find((entry) => entry.key === key);
          if (!item) return;
          event.preventDefault();
          onOpen?.(item);
        },
        horizontalAction: (step) => {
          if (!horizontalAction?.(step)) return false;
          event.preventDefault();
          return true;
        }
      });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [items, keys, selectedKey, onOpen, horizontalAction, onNavigate, enabled]);

  // 键盘移动后把选中卡滚进可视区
  useEffect(() => {
    if (!selectedKey) return;
    const selector = `[data-key="${String(selectedKey).replace(/["\\]/g, '\\$&')}"]`;
    document.querySelector(selector)?.scrollIntoView?.({ block: 'nearest' });
  }, [selectedKey]);

  return [selectedKey, setSelectedKey];
}
