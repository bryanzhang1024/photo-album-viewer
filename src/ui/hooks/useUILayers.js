import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { OVERLAY_SELECTOR } from './interactionKeys';

export const UILayersContext = createContext(null);
const PRIORITY = { viewer: 1, menu: 2, dialog: 3 };

/** Layout-time registration gives commands a synchronous owner and menus a reactive snapshot. */
export function useUILayers() {
  const entries = useRef(new Map());
  const topRef = useRef(null);
  const [top, setTop] = useState(null);
  const registry = useMemo(() => {
    const publish = () => {
      let next = null;
      for (const entry of entries.current.values()) {
        if (!next || PRIORITY[entry.type] >= PRIORITY[next.type]) next = entry;
      }
      topRef.current = next;
      setTop(next);
    };
    return {
      getTop: () => topRef.current,
      register(id, entry) {
        entries.current.set(id, { ...entry, id });
        publish();
        return () => {
          entries.current.delete(id);
          publish();
        };
      }
    };
  }, []);
  return { registry, top };
}

export function useUILayer(type, { active = true, onClose, blocksClose = false } = {}) {
  const registry = useContext(UILayersContext);
  const id = useRef(Symbol(type)).current;
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    if (!registry || !active) return undefined;
    return registry.register(id, { type, blocksClose, close: () => close.current?.() });
  }, [registry, id, type, active, blocksClose]);
  return useCallback(() => !registry || registry.getTop()?.id === id, [registry, id]);
}

export function useHasOverlay() {
  const registry = useContext(UILayersContext);
  return useCallback(
    () => registry ? Boolean(registry.getTop()) : Boolean(document.querySelector(OVERLAY_SELECTOR)),
    [registry]
  );
}
