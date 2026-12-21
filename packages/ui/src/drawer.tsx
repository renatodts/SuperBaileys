'use client';

import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  interrupted,
  lockAxis,
  mayStart,
  openFraction,
  type Sample,
  type Settled,
  type SwipeMode,
  settle,
  velocityOf,
} from './swipe';

/** Slide time of `drawer.css`; closing waits for it before the dialog is closed. */
const SLIDE_MS = 220;

export interface DrawerProps {
  /** The dialog's id, for the opening button's `aria-controls`. */
  id: string;
  /** Accessible name of the dialog. */
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Focus goes back here whenever the drawer closes (ui-guidelines Focus 5). */
  returnFocus: RefObject<HTMLElement | null>;
  /** Whether an opening gesture may start now (the menu button is shown, no other dialog is open). */
  canSwipe: () => boolean;
  /** A horizontal drag that starts in this element opens the drawer, beside the left edge. */
  openZone?: RefObject<HTMLElement | null>;
  /** The drawer closes when this media query stops matching (the window grew past the phone layout). */
  media?: string;
  children: ReactNode;
}

interface Track {
  id: number;
  mode: SwipeMode;
  x0: number;
  y0: number;
  dx: number;
  state: 'pending' | 'drag';
  width: number;
  samples: Sample[];
}

function inScrolledBox(target: EventTarget | null): boolean {
  let el = target instanceof Element ? target : null;
  while (el && el !== document.body && el !== document.documentElement) {
    if (el.scrollLeft > 0) return true;
    el = el.parentElement;
  }
  return false;
}

function reducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * A modal side drawer from the left (37-mobile-drawer, AD-054): a native `<dialog>` (inert page,
 * Esc), its own backdrop, and touch gestures to open and close it whose rules are in `swipe.ts`.
 * Styles: `@superbaileys/ui/drawer.css`.
 */
export function Drawer({
  id,
  label,
  open,
  onOpenChange,
  returnFocus,
  canSwipe,
  openZone,
  media,
  children,
}: DrawerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  /** How open the drawer is while a finger drags it (0..1), or null. */
  const [drag, setDrag] = useState<number | null>(null);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  closingRef.current = closing;
  const modal = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const track = useRef<Track | null>(null);
  const latest = useRef({ open, onOpenChange, canSwipe, openZone, returnFocus });
  latest.current = { open, onOpenChange, canSwipe, openZone, returnFocus };

  const lockScroll = useCallback((on: boolean) => {
    document.documentElement.classList.toggle('drawer-lock', on);
  }, []);

  /** Shows the drawer without making the page inert: only while an opening drag runs. */
  const showForDrag = useCallback(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    clearTimeout(closeTimer.current);
    setClosing(false);
    if (!dialog.open) {
      dialog.show();
      modal.current = false;
    }
    lockScroll(true);
  }, [lockScroll]);

  const showModal = useCallback(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    clearTimeout(closeTimer.current);
    setClosing(false);
    if (dialog.open && !modal.current) dialog.close();
    if (!dialog.open) dialog.showModal();
    modal.current = true;
    lockScroll(true);
    // Focus the drawer itself, never a field: no phone keyboard (criterion 5).
    dialog.focus();
  }, [lockScroll]);

  /** Slides the drawer out, then closes the dialog and gives focus back (criterion 4). */
  const hide = useCallback(
    (instant: boolean) => {
      const dialog = dialogRef.current;
      if (!dialog?.open) return;
      setClosing(true);
      clearTimeout(closeTimer.current);
      const done = () => {
        const hadFocus =
          !document.activeElement ||
          document.activeElement === document.body ||
          dialog.contains(document.activeElement);
        dialog.close();
        modal.current = false;
        setClosing(false);
        lockScroll(false);
        if (hadFocus) latest.current.returnFocus.current?.focus();
      };
      if (instant || reducedMotion()) done();
      else closeTimer.current = setTimeout(done, SLIDE_MS);
    },
    [lockScroll],
  );

  // The open prop drives the dialog.
  useEffect(() => {
    if (open) showModal();
    else if (track.current?.state !== 'drag') hide(false);
  }, [open, showModal, hide]);

  useEffect(
    () => () => {
      clearTimeout(closeTimer.current);
      document.documentElement.classList.remove('drawer-lock');
    },
    [],
  );

  // Close when the window leaves the phone layout (criterion 6).
  useEffect(() => {
    if (!media) return;
    const query = window.matchMedia(media);
    const onChange = () => {
      if (!query.matches && latest.current.open) latest.current.onOpenChange(false);
    };
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, [media]);

  // Gestures (criteria 9, 10, 11, 13).
  useEffect(() => {
    const finish = (result: Settled, instant: boolean) => {
      const t = track.current;
      track.current = null;
      setDrag(null);
      if (t?.state !== 'drag') return;
      const { open: isOpen, onOpenChange: change } = latest.current;
      if (result === 'open') {
        if (!isOpen) change(true);
      } else if (isOpen) {
        if (instant) hide(true);
        change(false);
      } else {
        hide(instant);
      }
    };
    const onStart = (e: TouchEvent) => {
      if (e.touches.length > 1) {
        // A second finger interrupts a drag (criterion 13).
        if (track.current) finish(interrupted(track.current.mode), true);
        return;
      }
      const touch = e.touches[0];
      const dialog = dialogRef.current;
      if (!touch || !dialog || closingRef.current) return;
      const isOpen = latest.current.open;
      const mode: SwipeMode = isOpen ? 'close' : 'open';
      const zone = latest.current.openZone?.current;
      const target = e.target instanceof Node ? e.target : null;
      const ok = mayStart({
        mode,
        x: touch.clientX,
        enabled: isOpen ? dialog.open : latest.current.canSwipe() && !dialog.open,
        onTopBar: !!zone && !!target && zone.contains(target),
        inScrolledBox: inScrolledBox(e.target),
        onDrawer: !!target && dialog.contains(target),
      });
      track.current = ok
        ? {
            id: touch.identifier,
            mode,
            x0: touch.clientX,
            y0: touch.clientY,
            dx: 0,
            state: 'pending',
            width: 0,
            samples: [{ x: touch.clientX, t: e.timeStamp }],
          }
        : null;
    };
    const onMove = (e: TouchEvent) => {
      const t = track.current;
      if (!t) return;
      const touch = Array.from(e.touches).find((x) => x.identifier === t.id);
      if (!touch) return;
      const dx = touch.clientX - t.x0;
      const dy = touch.clientY - t.y0;
      if (t.state === 'pending') {
        const axis = lockAxis(t.mode, dx, dy);
        if (axis === 'pending') return;
        if (axis === 'ignore') {
          track.current = null;
          return;
        }
        t.state = 'drag';
        if (t.mode === 'open') showForDrag();
        t.width = panelRef.current?.getBoundingClientRect().width ?? 0;
      }
      t.dx = dx;
      t.samples.push({ x: touch.clientX, t: e.timeStamp });
      if (t.samples.length > 20) t.samples.shift();
      setDrag(openFraction(t.mode, dx, t.width));
    };
    const onEnd = (e: TouchEvent) => {
      const t = track.current;
      if (!t) return;
      if (Array.from(e.touches).some((x) => x.identifier === t.id)) return;
      if (t.state !== 'drag') {
        track.current = null;
        return;
      }
      finish(settle(t.mode, t.dx, velocityOf(t.samples), t.width), false);
    };
    const onCancel = () => {
      const t = track.current;
      if (t) finish(interrupted(t.mode), true);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') onCancel();
    };
    // A page restored from the back-forward cache shows the drawer closed (criterion 13).
    const onPageShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      onCancel();
      setDrag(null);
      hide(true);
      if (latest.current.open) latest.current.onOpenChange(false);
    };
    const passive = { passive: true } as const;
    document.addEventListener('touchstart', onStart, passive);
    document.addEventListener('touchmove', onMove, passive);
    document.addEventListener('touchend', onEnd, passive);
    document.addEventListener('touchcancel', onCancel, passive);
    window.addEventListener('pagehide', onCancel);
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('touchstart', onStart);
      document.removeEventListener('touchmove', onMove);
      document.removeEventListener('touchend', onEnd);
      document.removeEventListener('touchcancel', onCancel);
      window.removeEventListener('pagehide', onCancel);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [hide, showForDrag]);

  const shown = open && !closing;
  const fraction = drag ?? (shown ? 1 : 0);
  const style = { '--drawer-open': fraction } as CSSProperties;
  return (
    <dialog
      id={id}
      ref={dialogRef}
      className={`drawer${shown ? ' is-open' : ''}${drag !== null ? ' is-dragging' : ''}`}
      aria-label={label}
      tabIndex={-1}
      style={style}
      onCancel={(e) => {
        // Esc: slide out like every other close (criterion 4).
        e.preventDefault();
        onOpenChange(false);
      }}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the backdrop is a pointer target only; Esc and "Fechar menu" close from the keyboard */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: as above */}
      <div className="drawer-scrim" onClick={() => onOpenChange(false)} />
      <div className="drawer-panel" ref={panelRef}>
        {children}
      </div>
    </dialog>
  );
}
