import { createContext, useContext, useLayoutEffect, useRef } from 'react';

export const MenuCapabilitiesContext = createContext(null);

/** Report only commands whose targets are owned by the current page. */
export default function useMenuCapabilities({ copyPath = false, previousSet = false, nextSet = false, moveAdjacent }) {
  const report = useContext(MenuCapabilitiesContext);
  const move = useRef(moveAdjacent);
  move.current = moveAdjacent;
  useLayoutEffect(() => {
    if (!report) return undefined;
    report({ copyPath, previousSet, nextSet, moveAdjacent: step => move.current?.(step) });
    return () => report(null);
  }, [report, copyPath, previousSet, nextSet]);
}
