import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listenRealtime } from '../lib/realtime';

// 61-crm-tools: one stream for the whole page, however many parts of it listen.

class FakeSource {
  static CLOSED = 2;
  static all: FakeSource[] = [];
  readyState = 1;
  onopen?: () => void;
  onerror?: () => void;
  change?: (m: { data: string }) => void;
  constructor() {
    FakeSource.all.push(this);
  }
  addEventListener(_type: string, fn: (m: { data: string }) => void) {
    this.change = fn;
  }
  close() {
    this.readyState = 2;
  }
}
const last = () => FakeSource.all.at(-1) as FakeSource;
const listener = () => ({ event: vi.fn(), reconnect: vi.fn() });

beforeEach(() => {
  FakeSource.all = [];
  vi.useFakeTimers();
  vi.stubGlobal('EventSource', FakeSource);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('listenRealtime', () => {
  it('shares one stream and closes it with the last listener', () => {
    const [a, b] = [listener(), listener()];
    const leaveA = listenRealtime(a);
    const leaveB = listenRealtime(b);
    expect(FakeSource.all).toHaveLength(1);
    a.event.mockImplementation(() => {
      throw new Error('broken part');
    });
    last().change?.({ data: 'not json' });
    last().change?.({ data: '{"kind":"contact"}' });
    expect(b.event.mock.calls).toEqual([[{ kind: 'contact' }]]);
    leaveA();
    leaveA();
    expect(last().readyState).toBe(1);
    leaveB();
    expect(last().readyState).toBe(2);
  });

  it('tells everybody after a drop, not at the first opening', () => {
    const a = listener();
    const leave = listenRealtime(a);
    last().onopen?.();
    expect(a.reconnect).not.toHaveBeenCalled();
    last().onopen?.();
    expect(a.reconnect).toHaveBeenCalledTimes(1);
    leave();
  });

  it('opens again with backoff after an error answer, and never once everybody left', () => {
    const leave = listenRealtime(listener());
    const fail = () => {
      last().readyState = 2;
      last().onerror?.();
    };
    fail();
    vi.advanceTimersByTime(1000);
    expect(FakeSource.all).toHaveLength(2);
    fail();
    vi.advanceTimersByTime(1000);
    expect(FakeSource.all).toHaveLength(2);
    vi.advanceTimersByTime(1000);
    expect(FakeSource.all).toHaveLength(3);
    fail();
    leave();
    vi.advanceTimersByTime(60_000);
    expect(FakeSource.all).toHaveLength(3);
  });
});
