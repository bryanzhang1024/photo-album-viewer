import { createContext, useContext, useLayoutEffect, useState } from 'react';

export const PANE_IDS = ['first', 'second'];
const other = id => id === 'first' ? 'second' : 'first';

export const PaneContext = createContext(null);

/** Global page commands have one owner. Passive filesystem events aren't commands. */
export function usePaneCommandOwner() {
  return useContext(PaneContext)?.focused ?? true;
}

export function useMeasuredSize(ref) {
  const [size, setSize] = useState(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const update = ({ width, height }) => {
      if (width <= 0 || height <= 0) return;
      setSize(previous => previous?.width === width && previous?.height === height ? previous : { width, height });
    };
    update(element.getBoundingClientRect());
    const observer = new ResizeObserver(entries => update(entries[0].contentRect));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

export function splitDirection(size, previous) {
  if (!size) return previous;
  const { width, height } = size;
  if (!previous) return width >= height ? 'horizontal' : 'vertical';
  if (width > height * 1.10) return 'horizontal';
  if (height > width * 1.10) return 'vertical';
  return previous;
}

/** Fixed slots keep the surviving pane mounted when split is collapsed or reopened. */
export function singlePane(tabId, paneId = 'first') {
  return { split: false, primary: paneId, focus: paneId, tabs: { [paneId]: tabId, [other(paneId)]: null } };
}

export function assignTab(layout, paneId, tabId) {
  return { ...layout, tabs: { ...layout.tabs, [paneId]: tabId } };
}

export function selectPaneTab(layout, tabId) {
  const visible = PANE_IDS.find(id => layout.tabs[id] === tabId);
  return visible ? { ...layout, focus: visible } : assignTab(layout, layout.focus, tabId);
}

export function openSplit(layout, secondTabId) {
  return { ...assignTab(layout, other(layout.primary), secondTabId), split: true };
}
