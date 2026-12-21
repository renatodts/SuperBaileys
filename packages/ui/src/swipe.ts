/**
 * Gesture rules of the side drawer (37-mobile-drawer, AD-054): where a drag may start, when it
 * counts as horizontal, how far the drawer follows the finger and where it settles on release.
 * Pure functions, so `packages/ui/test/swipe.test.ts` reaches every rule.
 */

/** A touch that starts this close to the left edge may open the drawer (best effort: Safari and Android may take it for Back). */
export const EDGE_PX = 24;
/** Travel after which a drag is judged horizontal or not. */
export const AXIS_LOCK_PX = 10;
/** Share of the drawer width a drag must cover to open (or close) on release. */
export const SETTLE_RATIO = 0.4;
/** Release speed, in px/ms, that opens (or closes) whatever the distance. */
export const FLICK_PX_PER_MS = 0.4;
/** Only samples this recent count for the release speed. */
export const VELOCITY_WINDOW_MS = 100;

/** `open`: a drag that starts with the drawer closed; `close`: one that starts with it open. */
export type SwipeMode = 'open' | 'close';
export type Settled = 'open' | 'closed';

export interface StartInput {
  mode: SwipeMode;
  /** Touch position from the left edge of the window, in px. */
  x: number;
  /** The drawer may move at all: menu button shown, no other modal dialog open. */
  enabled: boolean;
  /** The touch started on the top bar. */
  onTopBar: boolean;
  /** The touch started inside an element scrolled away from its left start (`scrollLeft > 0`). */
  inScrolledBox: boolean;
  /** The touch started on the open drawer or its backdrop. */
  onDrawer: boolean;
}

/** Whether a touch may become a drawer drag (criteria 9, 10, 11). */
export function mayStart(input: StartInput): boolean {
  if (!input.enabled) return false;
  if (input.mode === 'close') return input.onDrawer;
  if (input.onTopBar) return true;
  return input.x <= EDGE_PX && !input.inScrolledBox;
}

/**
 * After the first moves of a touch: `pending` until it travelled AXIS_LOCK_PX, then `drag` when
 * the move is mostly horizontal and in the mode's direction, else `ignore` for the rest of the touch.
 */
export function lockAxis(mode: SwipeMode, dx: number, dy: number): 'pending' | 'drag' | 'ignore' {
  if (Math.max(Math.abs(dx), Math.abs(dy)) < AXIS_LOCK_PX) return 'pending';
  if (Math.abs(dx) <= Math.abs(dy)) return 'ignore';
  const forward = mode === 'open' ? dx > 0 : dx < 0;
  return forward ? 'drag' : 'ignore';
}

/** How open the drawer is while the finger moved `dx` px: 0 closed, 1 fully open. */
export function openFraction(mode: SwipeMode, dx: number, width: number): number {
  if (width <= 0) return mode === 'open' ? 0 : 1;
  const f = mode === 'open' ? dx / width : 1 + dx / width;
  return Math.min(1, Math.max(0, f));
}

/**
 * Where the drawer settles when the finger lifts (criteria 9, 10): it opens after an opening drag
 * of SETTLE_RATIO of its width or a release moving right at FLICK_PX_PER_MS, and closes after a
 * closing drag of the same distance or a release moving left as fast; otherwise it goes back.
 */
export function settle(mode: SwipeMode, dx: number, velocity: number, width: number): Settled {
  const share = width > 0 ? Math.abs(dx) / width : 0;
  if (mode === 'open') {
    return (dx > 0 && share >= SETTLE_RATIO) || velocity >= FLICK_PX_PER_MS ? 'open' : 'closed';
  }
  return (dx < 0 && share >= SETTLE_RATIO) || velocity <= -FLICK_PX_PER_MS ? 'closed' : 'open';
}

/** An interrupted drag (touchcancel, pagehide, page hidden, a second finger) goes back to where it began (criterion 13). */
export function interrupted(mode: SwipeMode): Settled {
  return mode === 'open' ? 'closed' : 'open';
}

export interface Sample {
  x: number;
  t: number;
}

/** Release speed in px/ms over the samples of the last VELOCITY_WINDOW_MS (positive = right). */
export function velocityOf(samples: readonly Sample[]): number {
  const last = samples[samples.length - 1];
  if (!last) return 0;
  const recent = samples.filter((s) => last.t - s.t <= VELOCITY_WINDOW_MS);
  const first = recent[0];
  if (!first || last.t === first.t) return 0;
  return (last.x - first.x) / (last.t - first.t);
}
