import { createContext, useContext, useLayoutEffect } from 'react';

export const MenuCapabilitiesContext = createContext(null);

/** Report only commands whose targets are owned by the current page. */
export default function useMenuCapabilities({ copyPath = false, previousSet = false, nextSet = false }) {
  const report = useContext(MenuCapabilitiesContext);
  useLayoutEffect(() => {
    if (!report) return undefined;
    report({ copyPath, previousSet, nextSet });
    return () => report(null);
  }, [report, copyPath, previousSet, nextSet]);
}
