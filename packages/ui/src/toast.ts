// The rules and the list of the toasts (106-toasts, AD-125): what stays, for how long and where.
// `toaster.tsx` draws them.

export type ToastKind = 'success' | 'warning' | 'error';

export interface ToastAction {
  label: string;
  /** A place to go to; without it, `onPress` runs and the toast closes. */
  href?: string;
  onPress?: () => void;
}

export interface Toast {
  id: number;
  kind: ToastKind;
  text: string;
  action?: ToastAction;
  /** Milliseconds it still stays; null for one that waits to be closed. */
  left: number | null;
  /** It is fading out. */
  leaving?: boolean;
}

/** Successes on screen at once; errors and warnings do not count, and are never dropped. */
const MAX_SUCCESSES = 3;
const BASE_MS = 4000;
const PER_CHAR_MS = 50;
const SHORT_TEXT = 40;
const MAX_MS = 8000;
const WITH_ACTION_MS = 10_000;

/** How long a toast stays: longer to read, longer still with something to press; errors wait. */
export function lifeOf(kind: ToastKind, text: string, action?: ToastAction): number | null {
  if (kind !== 'success') return null;
  if (action) return WITH_ACTION_MS;
  return Math.min(MAX_MS, BASE_MS + PER_CHAR_MS * Math.max(0, text.length - SHORT_TEXT));
}

/** The list with one more: the same words take the place of the ones on screen. */
export function withToast(list: Toast[], next: Toast): Toast[] {
  const others = list.filter((t) => t.kind !== next.kind || t.text !== next.text);
  const extra = others.filter((t) => t.kind === 'success' && !t.leaving);
  const drop = next.kind === 'success' ? extra.slice(0, extra.length - MAX_SUCCESSES + 1) : [];
  return [...(drop.length ? others.filter((t) => !drop.includes(t)) : others), next];
}

const EDGE = 16;
const ROOM = 64;

/**
 * Where the toasts begin: at the top, or under the header of what is in front when it is there, so
 * its way back, its menu and its close button stay free. A header as tall as a side rail is no header.
 */
export function toastTop(
  headers: { top: number; bottom: number }[],
  viewportHeight: number,
): number {
  const header = headers.find(
    (h) => h.bottom > h.top && h.bottom > 0 && h.bottom - h.top <= viewportHeight / 3,
  );
  if (!header || header.top >= EDGE + ROOM) return EDGE;
  return Math.max(EDGE, header.bottom + 8);
}

/** The words need a region that is already there to be heard (criterion 6). */
const SETTLE_MS = 50;
const LEAVE_MS = 160;

/** Why no clock runs: the pointer or the focus is on the toasts, or the tab is not in view. */
export type Hold = 'pointer' | 'focus' | 'hidden';

/** The toasts of the page. The clocks are here, so moving or drawing them again never restarts one. */
export function createToasts() {
  let list: Toast[] = [];
  let waiting: Toast[] = [];
  let ids = 0;
  const holds = new Set<Hold>();
  const clocks = new Map<number, { timer: ReturnType<typeof setTimeout>; from: number }>();
  const listeners = new Set<() => void>();

  const set = (next: Toast[]) => {
    list = next;
    for (const id of clocks.keys()) if (!list.some((t) => t.id === id)) stop(id);
    for (const l of listeners) l();
  };
  const elapsed = (id: number) => Date.now() - (clocks.get(id)?.from ?? Date.now());
  function stop(id: number) {
    clearTimeout(clocks.get(id)?.timer);
    clocks.delete(id);
  }
  function start(t: Toast) {
    if (t.left === null || t.leaving || holds.size > 0 || clocks.has(t.id)) return;
    clocks.set(t.id, { timer: setTimeout(() => dismiss(t.id), t.left), from: Date.now() });
  }
  function dismiss(id: number) {
    if (waiting.some((t) => t.id === id)) {
      waiting = waiting.filter((t) => t.id !== id);
      for (const l of listeners) l();
    }
    if (!list.some((t) => t.id === id && !t.leaving)) return;
    stop(id);
    set(list.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
    setTimeout(() => set(list.filter((t) => t.id !== id)), LEAVE_MS);
  }
  function add(
    kind: ToastKind,
    text: string,
    action?: ToastAction,
    left = lifeOf(kind, text, action),
  ) {
    ids += 1;
    const next: Toast = { id: ids, kind, text, left, ...(action ? { action } : {}) };
    waiting.push(next);
    for (const l of listeners) l();
    setTimeout(() => {
      if (!waiting.includes(next)) return;
      waiting = waiting.filter((t) => t !== next);
      set(withToast(list, next));
      start(next);
    }, SETTLE_MS);
    return next.id;
  }
  return {
    add,
    dismiss,
    list: () => list,
    /** There is something to say, or about to be: the box takes its place before the words come. */
    active: () => list.length + waiting.length > 0,
    subscribe(l: () => void) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    /** Someone is reading, or nobody is looking: no toast goes away meanwhile. */
    pause(hold: Hold) {
      const already = holds.size > 0;
      holds.add(hold);
      if (already) return;
      list = list.map((t) =>
        t.left === null ? t : { ...t, left: Math.max(1000, t.left - elapsed(t.id)) },
      );
      for (const id of [...clocks.keys()]) stop(id);
    },
    resume(...ended: Hold[]) {
      if (holds.size === 0) return;
      for (const h of ended) holds.delete(h);
      if (holds.size > 0) return;
      for (const t of list) start(t);
    },
    /** The successes nobody had the time to read, for the page that loads next. */
    unread: () =>
      [...list, ...waiting]
        .filter((t) => t.kind === 'success' && !t.leaving && t.left !== null)
        .map((t) => ({ text: t.text, left: (t.left ?? 0) - elapsed(t.id) })),
  };
}
