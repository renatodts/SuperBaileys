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
