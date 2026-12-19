import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { handleSelectionKey, useIgnoreSelectionKey } from '../../hooks/selectionKeys';
import { adjacentSetStep, isPlainKey, isTrashKey } from '../../hooks/interactionKeys';

/** Keep keyboard selection independent of the click-to-open gesture and mounted rows. */
export default function useGridSelection({
  items = [], onOpen, onPreview, onTrash, switchSet, onRandom, onNavigate, enabled = true, scopeKey
}) {
  const ignoreSelectionKey = useIgnoreSelectionKey();
  const [selectedKey, setSelectedKey] = useState('');
  const [columns, setColumns] = useState(1);
  const [scrollRequest, setScrollRequest] = useState(null);
  const keys = useMemo(() => items.map((item) => item.key), [items]);
  const select = (key, index, preserveIfVisible = false) => {
    setSelectedKey(key);
    setScrollRequest({ index, align: 'nearest', preserveIfVisible });
  };

  useLayoutEffect(() => {
    setSelectedKey('');
    setScrollRequest(null);
  }, [scopeKey]);

  useEffect(() => {
    if (selectedKey && !keys.includes(selectedKey)) setSelectedKey('');
  }, [keys, selectedKey]);

  useEffect(() => {
    if (!enabled) return undefined;
    const onKey = (event) => {
      if (ignoreSelectionKey(event)) return;
      if (onTrash && selectedKey && !event.repeat && isTrashKey(event)) {
        const item = items[keys.indexOf(selectedKey)];
        if (item) {
          event.preventDefault();
          onTrash(item);
        }
        return;
      }
      const step = adjacentSetStep(event);
      if (step && switchSet) {
        event.preventDefault();
        if (!event.repeat) switchSet(step);
        return;
      }
      if (onRandom && isPlainKey(event) && event.key.toLowerCase() === 'r' && items.length) {
        event.preventDefault();
        if (!event.repeat) onRandom();
        return;
      }
      const open = (callback) => (key) => {
        const item = items[keys.indexOf(key)];
        if (!item || !callback) return;
        event.preventDefault();
        callback(item);
      };
      handleSelectionKey(event, {
        keys, columns, selectedKey, onNavigate, onSelect: select,
        onOpen: open(onOpen), onPreview: open(onPreview)
      });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [items, keys, columns, selectedKey, onOpen, onPreview, onTrash, switchSet, onRandom, onNavigate, enabled, ignoreSelectionKey]);

  return { selectedKey, setSelectedKey, select, setColumns, scrollRequest };
}
