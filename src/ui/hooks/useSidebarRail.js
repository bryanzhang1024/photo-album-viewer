import { useCallback, useEffect, useRef, useState } from 'react';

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
  const tabPending = useRef(false);
  const openedFromToolbar = useRef(false);
  const sidebarRef = useRef(null);
  const toggleRef = useRef(null);
  const rail = narrow || autoHide;
  const overlay = rail && open;
  const heldOpen = menuOpen || dragging;

  useEffect(() => {
    setOpen(false);
    inside.current = false;
    keyboardInside.current = false;
    openedFromToolbar.current = false;
  }, [rail, narrow]);

  useEffect(() => {
    if (!heldOpen && !inside.current && !keyboardInside.current
      && !openedFromToolbar.current) setOpen(false);
  }, [heldOpen]);

  useEffect(() => {
    // Only focus delivered by a Tab keystroke counts as keyboard navigation.
    // Menus and window activation can restore focus without any pointer event.
    const clearTab = () => { tabPending.current = false; };
    const onKeyDown = (event) => {
      tabPending.current = event.key === 'Tab' && !event.altKey && !event.ctrlKey && !event.metaKey
        && !event.isComposing && !event.defaultPrevented;
    };
    const startDrag = () => setDragging(true);
    const finishDrag = () => setDragging(false);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', clearTab, true);
    window.addEventListener('pointerdown', clearTab, true);
    window.addEventListener('blur', clearTab);
    window.addEventListener('dragstart', startDrag, true);
    window.addEventListener('dragend', finishDrag, true);
    window.addEventListener('drop', finishDrag, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', clearTab, true);
      window.removeEventListener('pointerdown', clearTab, true);
      window.removeEventListener('blur', clearTab);
      window.removeEventListener('dragstart', startDrag, true);
      window.removeEventListener('dragend', finishDrag, true);
      window.removeEventListener('drop', finishDrag, true);
    };
  }, []);

  const leaveSidebar = useCallback(() => {
    inside.current = false;
    keyboardInside.current = false;
    openedFromToolbar.current = false;
    if (!heldOpen) setOpen(false);
  }, [heldOpen]);

  useEffect(() => {
    if (!overlay) return;
    const onPointerMove = (event) => {
      const rect = sidebarRef.current?.getBoundingClientRect();
      if (!rect) return;
      const { clientX, clientY } = event;
      const withinWidth = clientX >= rect.left && clientX < rect.right;
      if (withinWidth && clientY >= rect.top && clientY < rect.bottom) {
        inside.current = true;
        openedFromToolbar.current = false;
        return;
      }
      // Allow the pointer to travel down from the toolbar toggle into the overlay.
      if (openedFromToolbar.current && withinWidth && clientY >= 0 && clientY < rect.top) return;
      // A keyboard-opened overlay has not been left if the pointer was never inside.
      if (inside.current || !keyboardInside.current) leaveSidebar();
    };
    window.addEventListener('pointermove', onPointerMove, true);
    document.addEventListener('mouseleave', leaveSidebar);
    window.addEventListener('blur', leaveSidebar);
    return () => {
      window.removeEventListener('pointermove', onPointerMove, true);
      document.removeEventListener('mouseleave', leaveSidebar);
      window.removeEventListener('blur', leaveSidebar);
    };
  }, [overlay, leaveSidebar]);

  const close = () => {
    keyboardInside.current = false;
    openedFromToolbar.current = false;
    setOpen(false);
    if (sidebarRef.current?.contains(document.activeElement)) toggleRef.current?.focus();
  };

  return {
    rail, overlay, close, toggleRef,
    toggle() {
      if (narrow) {
        if (overlay) close();
        else {
          openedFromToolbar.current = true;
          setOpen(true);
        }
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
        openedFromToolbar.current = false;
        if (rail) setOpen(true);
      },
      onMouseLeave: leaveSidebar,
      onPointerDownCapture() {
        keyboardInside.current = false;
        if (rail) setOpen(true);
      },
      onFocusCapture() {
        if (tabPending.current && !heldOpen) {
          tabPending.current = false;
          keyboardInside.current = true;
          if (rail) setOpen(true);
        }
      },
      onBlurCapture(event) {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        keyboardInside.current = false;
        if (!inside.current && !heldOpen) setOpen(false);
      },
      onClickCapture() {
        if (rail) setOpen(true);
      }
    }
  };
}
