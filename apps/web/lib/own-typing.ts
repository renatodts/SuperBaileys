// The attendant's own "typing…" on the customer's phone (AD-077): pure rules, used by
// app/own-typing.ts and tested in test/own-typing.test.ts.

/** WhatsApp drops "typing…" after about 10 s: renew it this often while the person types. */
export const OWN_TYPING_RENEW_MS = 8_000;
/** No key for this long means the person stopped: "typing…" goes away. */
export const OWN_TYPING_IDLE_MS = 6_000;

/**
 * Whether the box text is a message being written: not blank (whitespace never counts) and not a
 * quick-reply search (`/…`), in message mode only.
 */
export function typesToCustomer(text: string, noteMode: boolean, disabled: boolean): boolean {
  if (noteMode || disabled) return false;
  const t = text.trim();
  return t.length > 0 && !t.startsWith('/');
}

export interface OwnTypingState {
  /** A `composing` is out and not yet followed by `paused`. */
  typing: boolean;
  lastSentAt: number;
  lastKeyAt: number;
}

/** What to send now, if anything, given whether the box is typing to the customer. */
export function nextOwnTyping(
  s: OwnTypingState,
  active: boolean,
  now: number,
): 'composing' | 'paused' | null {
  const fresh = active && now - s.lastKeyAt < OWN_TYPING_IDLE_MS;
  if (fresh) return !s.typing || now - s.lastSentAt >= OWN_TYPING_RENEW_MS ? 'composing' : null;
  return s.typing ? 'paused' : null;
}
