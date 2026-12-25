/** Where the list goes: under the line of its place, or over it when there is more room there. */
export function placeList(
  at: { left: number; top: number; bottom: number },
  list: { width: number; height: number },
  view: { left: number; top: number; width: number; height: number },
): { left: number; top: number; maxHeight: number } {
  const GAP = 6;
  const EDGE = 8;
  const under = view.top + view.height - EDGE - (at.bottom + GAP);
  const over = at.top - GAP - (view.top + EDGE);
  const below = under >= list.height || under >= over;
  const maxHeight = Math.max(80, Math.min(list.height, below ? under : over));
  const right = view.left + view.width - EDGE - list.width;
  return {
    left: Math.round(Math.max(view.left + EDGE, Math.min(at.left, right))),
    top: Math.round(below ? at.bottom + GAP : at.top - GAP - maxHeight),
    maxHeight: Math.round(maxHeight),
  };
}
