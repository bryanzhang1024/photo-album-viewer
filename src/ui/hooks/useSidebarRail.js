import { useEffect, useRef, useState } from 'react';

const PREFERENCE_KEY = 'pav.sidebar.autoHide.v1';

function readPreference() {
  try {
    return localStorage.getItem(PREFERENCE_KEY) === 'true';
  } catch (_) {
    return false;
  }
}

export default function useSidebarRail(narrow, menuOpen) {
  const [autoHide, setAutoHide] = useState(readPreference);
  const [open, setOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const inside = useRef(false);
  const keyboardInside = useRef(false);
  const pointerFocus = useRef(false);
  const sidebarRef = useRef(null);
  const toggleRef = useRef(null);
  const rail = narrow || autoHide;
  const overlay = rail && open;

  useEffect(() => {
    setOpen(false);
    inside.current = false;
    keyboardInside.current = false;
  }, [rail, narrow]);

  useEffect(() => {
    if (!menuOpen && !dragging && !inside.current && !keyboardInside.current) setOpen(false);
  }, [menuOpen, dragging]);

  useEffect(() => {
    const releasePointer = () => { pointerFocus.current = false; };
    const startDrag = () => {
      releasePointer();
      setDragging(true);
    };
    const finishDrag = () => setDragging(false);
    window.addEventListener('pointerup', releasePointer, true);
    window.addEventListener('pointercancel', releasePointer, true);
    window.addEventListener('dragstart', startDrag, true);
    window.addEventListener('dragend', finishDrag, true);
    window.addEventListener('drop', finishDrag, true);
    return () => {
      window.removeEventListener('pointerup', releasePointer, true);
      window.removeEventListener('pointercancel', releasePointer, true);
      window.removeEventListener('dragstart', startDrag, true);
      window.removeEventListener('dragend', finishDrag, true);
      window.removeEventListener('drop', finishDrag, true);
    };
  }, []);

  const close = () => {
    keyboardInside.current = false;
    setOpen(false);
    if (sidebarRef.current?.contains(document.activeElement)) toggleRef.current?.focus();
  };

  return {
    rail, overlay, close, toggleRef,
    toggle() {
      if (narrow) {
        if (overlay) close();
        else setOpen(true);
        return;
      }
      setAutoHide(!autoHide);
      try {
        localStorage.setItem(PREFERENCE_KEY, String(!autoHide));
      } catch (_) { /* The in-window preference still works. */ }
    },
    events: {
      ref: sidebarRef,
      onMouseEnter() {
        inside.current = true;
        if (rail) setOpen(true);
      },
      onMouseLeave() {
        inside.current = false;
        if (!keyboardInside.current && !menuOpen && !dragging) setOpen(false);
      },
      onPointerDownCapture() {
        pointerFocus.current = true;
        keyboardInside.current = false;
        if (rail) setOpen(true);
      },
      onFocusCapture() {
        if (!pointerFocus.current && !menuOpen && !dragging) {
          keyboardInside.current = true;
          if (rail) setOpen(true);
        }
      },
      onBlurCapture(event) {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        keyboardInside.current = false;
        if (!inside.current && !menuOpen && !dragging) setOpen(false);
      },
      onClickCapture() {
        if (rail) setOpen(true);
      }
    }
  };
}
