import { useContext, useEffect, useState } from 'react';
import { PaneContext } from './usePaneLayout';

/** 窗口内宽（resize 时更新），用于按宽度而不是分档做细调。 */
export default function useWindowWidth() {
  const paneWidth = useContext(PaneContext)?.width;
  const useWindow = paneWidth === undefined;
  const [width, setWidth] = useState(() => (typeof window === 'undefined' ? 1440 : window.innerWidth));

  useEffect(() => {
    if (!useWindow) return undefined;
    setWidth(window.innerWidth);
    let frame = 0;
    const onResize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setWidth(window.innerWidth));
    };
    window.addEventListener('resize', onResize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', onResize);
    };
  }, [useWindow]);

  return paneWidth ?? width;
}
