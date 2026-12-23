// Where the card of a `Tour` goes (95-ux-review criterion 16): a pure function, so it is tested alone.

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}
export interface Size {
  width: number;
  height: number;
}

/** From the light to the card, and from the card to the edge of the window. */
export const TOUR_GAP = 16;
export const TOUR_EDGE = 12;

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));

/**
 * The first side of the light with room for the whole card: right, below, left, above. With room on no
 * side the card goes inside, at the end of the window farther from the middle of the light. With
 * nothing to light it goes in the middle.
 */
export function placeTourCard(target: Box | null, card: Size, view: Size): Box {
  const maxLeft = Math.max(TOUR_EDGE, view.width - card.width - TOUR_EDGE);
  const maxTop = Math.max(TOUR_EDGE, view.height - card.height - TOUR_EDGE);
  const at = (left: number, top: number): Box => ({
    ...card,
    left: Math.round(clamp(left, TOUR_EDGE, maxLeft)),
    top: Math.round(clamp(top, TOUR_EDGE, maxTop)),
  });
  if (!target) return at((view.width - card.width) / 2, (view.height - card.height) / 2);
  const right = target.left + target.width;
  const bottom = target.top + target.height;
  const middle = target.top + target.height / 2;
  const wide = card.width + TOUR_GAP + TOUR_EDGE;
  const tall = card.height + TOUR_GAP + TOUR_EDGE;
  // a tall light keeps the card near its top, a small one has it at its middle
  const beside = Math.min(middle - card.height / 2, target.top + TOUR_GAP * 4);
  if (view.width - right >= wide) return at(right + TOUR_GAP, beside);
  if (view.height - bottom >= tall) return at(target.left, bottom + TOUR_GAP);
  if (target.left >= wide) return at(target.left - TOUR_GAP - card.width, beside);
  if (target.top >= tall) return at(target.left, target.top - TOUR_GAP - card.height);
  return at(
    target.left + (target.width - card.width) / 2,
    middle < view.height / 2 ? maxTop : TOUR_EDGE,
  );
}

/**
 * The step to show when what can be lit changed: the same one while it can, else the next that can,
 * else the last. Null when there is none.
 */
export function stepToShow(
  all: readonly string[],
  shown: readonly string[],
  now: string,
): string | null {
  if (shown.includes(now)) return now;
  const rest = all.slice(all.indexOf(now) + 1);
  return rest.find((id) => shown.includes(id)) ?? shown.at(-1) ?? null;
}
