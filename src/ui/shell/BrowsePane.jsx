import React, { useRef } from 'react';
import { PaneContext, useMeasuredSize } from '../hooks/usePaneLayout';

export default function BrowsePane({ id, primary, split, focused, onFocus, dropProps, feedback, children }) {
  const ref = useRef(null);
  const size = useMeasuredSize(ref);
  // React portals bubble through this component, but are not pane focus targets.
  const activate = event => {
    if (event.currentTarget.contains(event.target)) onFocus(id);
  };
  return (
    <section
      ref={ref}
      className="main browse-pane"
      data-focused={focused}
      role={split ? 'region' : undefined}
      aria-label={split ? (primary ? '主窗格' : '副窗格') : undefined}
      tabIndex={split ? 0 : undefined}
      onFocusCapture={activate}
      onPointerDownCapture={activate}
      onClickCapture={activate}
      onContextMenuCapture={activate}
      {...dropProps}
    >
      <PaneContext.Provider value={{ id, focused, width: split ? size?.width : undefined }}>
        {children}
      </PaneContext.Provider>
      {feedback}
    </section>
  );
}
