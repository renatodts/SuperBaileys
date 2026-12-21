import { InboxError } from './inbox.js';

/**
 * The reorder contract (41-base-components, AD-057): move one item right after a sibling
 * (`null` = first) in the server's current order. Returns the new order of ids, or null when the
 * item already sits there. Throws 400 `invalid_request` when `after` is the item itself and 409
 * `order_changed` when `after` is not a sibling any more (deleted meanwhile, another list).
 */
export function placeAfter(
  ids: readonly string[],
  id: string,
  after: string | null,
): string[] | null {
  if (after === id) throw new InboxError(400, 'invalid_request');
  const from = ids.indexOf(id);
  if (from < 0) throw new InboxError(404, 'not_found');
  if (after !== null && !ids.includes(after)) throw new InboxError(409, 'order_changed');
  const rest = ids.filter((x) => x !== id);
  const at = after === null ? 0 : rest.indexOf(after) + 1;
  const next = [...rest.slice(0, at), id, ...rest.slice(at)];
  return next.every((x, i) => x === ids[i]) ? null : next;
}
