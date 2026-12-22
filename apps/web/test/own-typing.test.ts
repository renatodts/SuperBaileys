import { describe, expect, it } from 'vitest';
import { nextOwnTyping, OWN_TYPING_RENEW_MS, typesToCustomer } from '../lib/own-typing';

// AD-078: the attendant's own "typing…" on the customer's phone.

describe('typesToCustomer', () => {
  it('counts only a written message: no blanks, no quick-reply search, no note', () => {
    expect(typesToCustomer('oi', false, false)).toBe(true);
    expect(typesToCustomer('   \n ', false, false)).toBe(false);
    expect(typesToCustomer(' /pix', false, false)).toBe(false);
    expect(typesToCustomer('oi', true, false)).toBe(false);
    expect(typesToCustomer('oi', false, true)).toBe(false);
  });
});

describe('nextOwnTyping', () => {
  const idle = { typing: false, lastSentAt: 0, lastKeyAt: 0 };
  it('types on the first key, renews every 8 s while keys come, stops when they stop', () => {
    const now = 100_000;
    expect(nextOwnTyping({ ...idle, lastKeyAt: now }, true, now)).toBe('composing');
    const typing = { typing: true, lastSentAt: now, lastKeyAt: now };
    expect(nextOwnTyping(typing, true, now + 1_000)).toBeNull();
    expect(
      nextOwnTyping(
        { ...typing, lastKeyAt: now + OWN_TYPING_RENEW_MS },
        true,
        now + OWN_TYPING_RENEW_MS,
      ),
    ).toBe('composing');
    expect(nextOwnTyping(typing, true, now + 6_000)).toBe('paused');
    expect(nextOwnTyping(typing, false, now + 1)).toBe('paused');
    expect(nextOwnTyping(idle, false, now)).toBeNull();
  });
});
