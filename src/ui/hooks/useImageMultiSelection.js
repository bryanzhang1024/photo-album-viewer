import { useHasOverlay } from './useUILayers';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke, CHANNELS } from '../data/ipc';

import { usePaneCommandOwner } from './usePaneLayout';
import { isEditable } from './interactionKeys';

/** 只管理照片多选；键盘导航和查看器仍由原入口负责。items 是当前有序的 {key,path}。 */
export default function useImageMultiSelection({
  items, scopeKey, fallbackKey, setFallbackKey, fallbackPath, enabled = true, copyFilesEnabled = true, selectAll = false
}) {
  const hasOverlay = useHasOverlay();
  const focused = usePaneCommandOwner();
  const [selectedKeys, setSelectedKeys] = useState(() => new Set());
  const [message, setMessage] = useState('');
  const anchor = useRef(null);
  const copyGeneration = useRef(0);
  const selectableKeys = useMemo(() => new Set(items.map(item => item.key)), [items]);
  const selectedItems = useMemo(() => selectedKeys.size
    ? items.filter(item => selectedKeys.has(item.key)) : [], [items, selectedKeys]);
  const selectedPaths = useMemo(() => [...new Set(selectedItems.map(item => item.path))], [selectedItems]);
  const fallbackItem = useMemo(() => !selectedKeys.size && fallbackKey
    ? items.find(item => item.key === fallbackKey) : null, [items, selectedKeys.size, fallbackKey]);
  const actionItems = fallbackItem ? [fallbackItem] : selectedItems;
  const imagePaths = useMemo(() => fallbackItem ? [fallbackItem.path] : selectedPaths, [fallbackItem, selectedPaths]);

  const clear = useCallback(() => {
    setSelectedKeys(previous => previous.size ? new Set() : previous);
    anchor.current = null;
    copyGeneration.current++;
    setMessage('');
  }, []);
  useEffect(() => { clear(); }, [scopeKey, clear]);
  useEffect(() => {
    setSelectedKeys(prev => {
      if ([...prev].every(key => selectableKeys.has(key))) return prev;
      return new Set([...prev].filter(key => selectableKeys.has(key)));
    });
    if (!selectableKeys.has(anchor.current)) anchor.current = null;
  }, [selectableKeys]);

  const removeKeys = useCallback(keys => {
    setSelectedKeys(previous => [...keys].some(key => previous.has(key))
      ? new Set([...previous].filter(key => !keys.has(key))) : previous);
    if (keys.has(anchor.current)) anchor.current = null;
  }, []);

  const handleClick = useCallback((key, event) => {
    if (!enabled || !selectableKeys.has(key) || !(event.metaKey || event.shiftKey)) return false;
    event.preventDefault();
    copyGeneration.current++;
    setMessage('');
    if (event.shiftKey) {
      const to = items.findIndex(item => item.key === key);
      const from = items.findIndex(item => item.key === (anchor.current ?? fallbackKey));
      setSelectedKeys(new Set(items.slice(from < 0 ? to : Math.min(from, to), Math.max(from, to) + 1).map(item => item.key)));
      if (from < 0) anchor.current = key;
    } else {
      setSelectedKeys(prev => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
      anchor.current = key;
    }
    return true;
  }, [enabled, fallbackKey, items, selectableKeys]);

  const setBoxSelection = useCallback((keys, snapshot) => {
    const next = new Set(keys.filter(key => selectableKeys.has(key)));
    const toggleBase = snapshot?.toggleBase;
    if (toggleBase) {
      // 每次都和起框选区比较；移出选框时，原来选中的项自然恢复。
      for (const key of toggleBase) {
        if (selectableKeys.has(key) && !next.delete(key)) next.add(key);
      }
      // 反选为零张时，调用方不能再用单图高亮填补空选区。
      if (fallbackKey) setFallbackKey?.('');
    }
    setSelectedKeys(next);
    anchor.current = toggleBase && next.has(snapshot.anchor) ? snapshot.anchor : (next.values().next().value ?? null);
    copyGeneration.current++;
    setMessage('');
  }, [fallbackKey, selectableKeys, setFallbackKey]);

  const captureBoxSelection = toggle => {
    const snapshot = { keys: selectedKeys, anchor: anchor.current };
    if (!toggle) return snapshot;
    const toggleBase = selectedKeys.size === 0 && selectableKeys.has(fallbackKey)
      ? new Set([fallbackKey]) : selectedKeys;
    return { ...snapshot, fallbackKey, toggleBase };
  };
  const restoreBoxSelection = snapshot => {
    setSelectedKeys(new Set([...snapshot.keys].filter(key => selectableKeys.has(key))));
    anchor.current = selectableKeys.has(snapshot.anchor) ? snapshot.anchor : null;
    if (snapshot.toggleBase) setFallbackKey?.(snapshot.fallbackKey);
  };

  const copyToClipboard = useCallback(async (paths, asText) => {
    if (!paths.length) return;
    const generation = ++copyGeneration.current;
    setMessage(asText ? '正在复制路径…' : '正在复制…');
    try {
      const channel = asText ? CHANNELS.COPY_PATHS_TO_CLIPBOARD : CHANNELS.COPY_IMAGES_TO_CLIPBOARD;
      const result = await invoke(channel, paths);
      if (!result?.success) throw new Error(result?.error || '未能写入系统剪贴板');
      if (generation === copyGeneration.current) {
        setMessage(asText ? `已复制 ${result.count} 条路径` : `已复制 ${result.count} 张原图`);
      }
    } catch (error) {
      if (generation === copyGeneration.current) setMessage(`复制失败：${error?.message || '请重试'}`);
    }
  }, []);
  const copyPathsToClipboard = useCallback(paths => copyToClipboard(paths, true), [copyToClipboard]);

  useEffect(() => {
    if (!focused || !enabled || !selectAll) return undefined;
    const onSelectAll = event => {
      if (event.defaultPrevented || !items.length || isEditable(event.target) || isEditable(document.activeElement)
        || hasOverlay()) return;
      event.preventDefault();
      setBoxSelection(items.map(item => item.key));
    };
    const onKey = event => {
      if (event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.isComposing
        && event.key.toLowerCase() === 'a') onSelectAll(event);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pav:select-all-images', onSelectAll);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pav:select-all-images', onSelectAll);
    };
  }, [focused, enabled, items, selectAll, setBoxSelection, hasOverlay]);

  const copyFilesToClipboard = useCallback(paths => copyToClipboard(paths, false), [copyToClipboard]);

  useEffect(() => {
    if (!focused || !enabled) return undefined;
    const canCopy = event => !event.defaultPrevented && !isEditable(document.activeElement) && !isEditable(event.target)
      && !hasOverlay();
    const onCopy = event => {
      if (!copyFilesEnabled || !imagePaths.length || !canCopy(event)) return;
      event.preventDefault();
      void copyToClipboard(imagePaths, false);
    };
    const onCopyPath = event => {
      const paths = imagePaths.length ? imagePaths : (fallbackPath ? [fallbackPath] : []);
      if (!paths.length || !canCopy(event)) return;
      event.preventDefault();
      void copyPathsToClipboard(paths);
    };
    // 原生菜单命令与系统默认 copy 事件使用同一条处理路径，避免键盘/菜单各写一次。
    window.addEventListener('pav:copy-selection', onCopy);
    window.addEventListener('copy', onCopy);
    window.addEventListener('pav:copy-selection-path', onCopyPath);
    return () => {
      window.removeEventListener('pav:copy-selection', onCopy);
      window.removeEventListener('copy', onCopy);
      window.removeEventListener('pav:copy-selection-path', onCopyPath);
      copyGeneration.current++;
    };
  }, [focused, enabled, copyFilesEnabled, imagePaths, fallbackPath, copyToClipboard, copyPathsToClipboard, hasOverlay]);

  return {
    scopeKey, selectedKeys, selectableKeys, selectedPaths, actionItems, message,
    handleClick, setBoxSelection, captureBoxSelection, restoreBoxSelection, clear, removeKeys, copyPathsToClipboard, copyFilesToClipboard
  };
}
