/** Rules of `ChatScroll` (113-chat-scroll, AD-133): when a chat follows its new messages. */

/** Closer to the end than this, the person is at the end: a finger never stops at the exact pixel. */
export const END_SLACK_PX = 32;

export interface ScrollPlace {
  /** `scrollTop`, `scrollHeight` and `clientHeight` of the scroller. */
  top: number;
  height: number;
  view: number;
}

export const atEnd = ({ top, height, view }: ScrollPlace): boolean =>
  height - top - view <= END_SLACK_PX;

/**
 * Whether the chat still follows after a scroll. Only a move up stops it: messages that grow between
 * our own scroll and its event leave the end behind with nobody having moved.
 */
export function followsAfter(following: boolean, lastTop: number, now: ScrollPlace): boolean {
  if (atEnd(now)) return true;
  return following && now.top >= lastTop;
}

/** Whether the newest message changed for a newer one; a count that went down is a message taken back. */
export function isNewer(
  before: string | number | undefined,
  now: string | number | undefined,
): boolean {
  if (now === undefined || now === before) return false;
  return !(typeof before === 'number' && typeof now === 'number' && now < before);
}
