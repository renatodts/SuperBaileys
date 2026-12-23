import { describe, expect, it } from 'vitest';
import { atEnd, followsAfter, isNewer } from '../src/chat-end';

describe('following a chat (113-chat-scroll criteria 2, 3)', () => {
  const at = (top: number, height = 1000) => ({ top, height, view: 400 });

  it('is at the end within a finger of it, and in a chat with nothing to scroll', () => {
    expect(atEnd(at(600))).toBe(true);
    expect(atEnd(at(570))).toBe(true);
    expect(atEnd(at(560))).toBe(false);
    expect(atEnd({ top: 0, height: 300, view: 400 })).toBe(true);
  });

  it('stops only when the person moves up, and follows again at the end', () => {
    expect(followsAfter(true, 600, at(400))).toBe(false);
    // a message grew between our scroll and its event
    expect(followsAfter(true, 600, at(600, 1300))).toBe(true);
    // down, but not to the end
    expect(followsAfter(false, 100, at(300))).toBe(false);
    expect(followsAfter(false, 300, at(600))).toBe(true);
  });

  it('tells a newer message from one taken back', () => {
    expect(isNewer('a', 'b')).toBe(true);
    expect(isNewer('a', 'a')).toBe(false);
    expect(isNewer(undefined, 'a')).toBe(true);
    expect(isNewer('a', undefined)).toBe(false);
    expect(isNewer(3, 4)).toBe(true);
    expect(isNewer(4, 3)).toBe(false);
  });
});
