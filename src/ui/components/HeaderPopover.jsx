import React, { useEffect, useId, useRef, useState } from 'react';

/** A low-frequency page action, kept on the same row as its trigger. */
export default function HeaderPopover({ label, warning = false, children }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const container = useRef(null);
  const trigger = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const dismiss = (event) => {
      if (!container.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return (
    <div className="header-popover" ref={container}>
      <button className={warning ? 'status-pill' : 'text-button'} type="button" ref={trigger}
        aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
        {label}
      </button>
      {open ? <div className="header-popover-panel" id={id}>{children}</div> : null}
    </div>
  );
}
