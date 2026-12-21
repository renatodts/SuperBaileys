/**
 * Rules of drag-to-reorder (41-base-components, AD-057), kept out of the component so vitest
 * reaches them. `SortableList` (`sortable.tsx`) feeds pointer and key input here.
 */

/** A press on a handle becomes a drag only after this much movement (a click never drags). */
export const DRAG_START_PX = 6;
/** While the dragged row is this close to its scroll container's edge, the container scrolls. */
export const AUTO_SCROLL_EDGE_PX = 48;
/** The fastest edge scroll, in px per animation frame (right at the edge). */
export const AUTO_SCROLL_MAX_PX = 18;

/** Whether a press has moved far enough to start a drag. */
export function dragStarted(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) > DRAG_START_PX;
}

/** The list with the item at `from` moved to index `to` (both clamped to the list). */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  if (from < 0 || from >= next.length) return next;
  const [item] = next.splice(from, 1);
  const at = Math.max(0, Math.min(to, next.length));
  next.splice(at, 0, item as T);
  return next;
}

/**
 * Where a dragged row lands: the count of the other rows whose midpoint is above the pointer.
 * `mids` are the rows' vertical midpoints in the same coordinates as `y`, in list order.
 */
export function dropIndex(y: number, mids: readonly number[], from: number): number {
  let to = 0;
  for (const [i, mid] of mids.entries()) if (i !== from && mid < y) to++;
  return to;
}

/** The new index for a key pressed on a picked row, or null when the key is not a move. */
export function keyMove(index: number, key: string, count: number): number | null {
  switch (key) {
    case 'ArrowUp':
    case 'ArrowLeft':
      return Math.max(0, index - 1);
    case 'ArrowDown':
    case 'ArrowRight':
      return Math.min(count - 1, index + 1);
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}

/** The id the moved item follows after the move (`null` = first): the api's `after` (AD-057). */
export function afterOf(ids: readonly string[], from: number, to: number): string | null {
  const next = moveItem(ids, from, to);
  const at = next.indexOf(ids[from] as string);
  return at <= 0 ? null : (next[at - 1] ?? null);
}

/**
 * How far to scroll the container this frame: negative near the top edge, positive near the
 * bottom, faster closer to the edge, 0 elsewhere. `top`/`bottom` are the container's visible edges.
 */
export function autoScrollStep(y: number, top: number, bottom: number): number {
  const edge = Math.min(AUTO_SCROLL_EDGE_PX, (bottom - top) / 3);
  if (edge <= 0) return 0;
  if (y < top + edge) {
    const depth = Math.min(1, (top + edge - y) / edge);
    return -Math.ceil(AUTO_SCROLL_MAX_PX * depth);
  }
  if (y > bottom - edge) {
    const depth = Math.min(1, (y - (bottom - edge)) / edge);
    return Math.ceil(AUTO_SCROLL_MAX_PX * depth);
  }
  return 0;
}

/** One column of a board while a card is dragged: its horizontal span and its cards' midpoints. */
export interface BoardColumnBox {
  left: number;
  right: number;
  mids: readonly number[];
}

/** A card's place on a board: column index and index in that column. */
export interface BoardSpot {
  col: number;
  index: number;
}

/**
 * Where a dragged card lands on a board (48-screen-layout criterion 34): the column under `x`
 * (the nearest one when between columns), at the count of its other cards whose midpoint is
 * above `y`. `from` is where the card is drawn now, so its own row is skipped.
 */
export function boardDrop(
  x: number,
  y: number,
  columns: readonly BoardColumnBox[],
  from: BoardSpot,
): BoardSpot | null {
  if (columns.length === 0) return null;
  let col = 0;
  let best = Number.POSITIVE_INFINITY;
  for (const [i, c] of columns.entries()) {
    const d = x < c.left ? c.left - x : x > c.right ? x - c.right : 0;
    if (d < best) {
      best = d;
      col = i;
    }
  }
  const mids = columns[col]?.mids ?? [];
  return { col, index: dropIndex(y, mids, col === from.col ? from.index : -1) };
}

/**
 * A key pressed on a picked card (criterion 35): ↑/↓ in its column, ←/→ to the same index of the
 * previous or next column (clamped), Home and End; null when the key is not a move. `lengths`
 * are the columns' card counts without the picked card.
 */
export function boardKeyMove(
  at: BoardSpot,
  key: string,
  lengths: readonly number[],
): BoardSpot | null {
  const len = (c: number) => lengths[c] ?? 0;
  switch (key) {
    case 'ArrowUp':
      return { col: at.col, index: Math.max(0, at.index - 1) };
    case 'ArrowDown':
      return { col: at.col, index: Math.min(len(at.col), at.index + 1) };
    case 'ArrowLeft':
      if (at.col === 0) return at;
      return { col: at.col - 1, index: Math.min(at.index, len(at.col - 1)) };
    case 'ArrowRight':
      if (at.col >= lengths.length - 1) return at;
      return { col: at.col + 1, index: Math.min(at.index, len(at.col + 1)) };
    case 'Home':
      return { col: at.col, index: 0 };
    case 'End':
      return { col: at.col, index: len(at.col) };
    default:
      return null;
  }
}
