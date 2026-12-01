import { useEffect } from 'react';
import { applyTheme } from '../data/settings';

/** Both renderer windows follow live system appearance when set to Auto. */
export default function useAppTheme(theme) {
  useEffect(() => {
    applyTheme(theme);
    if (theme !== 'auto' || !window.matchMedia) return undefined;
    const media = window.matchMedia('(prefers-color-scheme: light)');
    const update = () => applyTheme(theme);
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, [theme]);
}
