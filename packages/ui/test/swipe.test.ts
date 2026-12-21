import { describe, expect, it } from 'vitest';
import {
  AXIS_LOCK_PX,
  EDGE_PX,
  FLICK_PX_PER_MS,
  interrupted,
  lockAxis,
  mayStart,
  openFraction,
  SETTLE_RATIO,
  settle,
  VELOCITY_WINDOW_MS,
  velocityOf,
} from '../src/swipe';

const W = 320;
const base = {
  mode: 'open' as const,
  x: 200,
  enabled: true,
  onTopBar: false,
  inScrolledBox: false,
  onDrawer: false,
};

describe('mayStart (criteria 9, 10, 11)', () => {
  it('opens from the left edge or the top bar', () => {
    expect(mayStart({ ...base, x: EDGE_PX })).toBe(true);
    expect(mayStart({ ...base, x: EDGE_PX + 1 })).toBe(false);
    expect(mayStart({ ...base, x: 200, onTopBar: true })).toBe(true);
  });
  it('leaves an edge touch inside a box scrolled away from its start to the box', () => {
    expect(mayStart({ ...base, x: 5, inScrolledBox: true })).toBe(false);
    // the top bar never scrolls sideways; a scrolled box there still opens
    expect(mayStart({ ...base, x: 5, inScrolledBox: true, onTopBar: true })).toBe(true);
  });
  it('closes only from the drawer or its backdrop', () => {
    expect(mayStart({ ...base, mode: 'close', onDrawer: true })).toBe(true);
    expect(mayStart({ ...base, mode: 'close', onDrawer: false, onTopBar: true })).toBe(false);
  });
  it('never starts when the drawer may not move (wide window, chat open, another dialog)', () => {
    expect(mayStart({ ...base, x: 1, onTopBar: true, enabled: false })).toBe(false);
    expect(mayStart({ ...base, mode: 'close', onDrawer: true, enabled: false })).toBe(false);
  });
});

describe('lockAxis (criterion 11)', () => {
  it('waits for AXIS_LOCK_PX of travel', () => {
    expect(lockAxis('open', AXIS_LOCK_PX - 1, 0)).toBe('pending');
    expect(lockAxis('open', AXIS_LOCK_PX, 0)).toBe('drag');
  });
  it('ignores a mostly vertical move: 12 px down and 4 px right', () => {
    expect(lockAxis('open', 4, 12)).toBe('ignore');
    expect(lockAxis('open', 10, 10)).toBe('ignore');
  });
  it('drags only in the direction of the mode', () => {
    expect(lockAxis('open', -15, 0)).toBe('ignore');
    expect(lockAxis('close', -15, 2)).toBe('drag');
    expect(lockAxis('close', 15, 0)).toBe('ignore');
  });
});

describe('openFraction', () => {
  it('follows the finger, clamped to 0..1', () => {
    expect(openFraction('open', 160, W)).toBe(0.5);
    expect(openFraction('open', -20, W)).toBe(0);
    expect(openFraction('open', 999, W)).toBe(1);
    expect(openFraction('close', -80, W)).toBe(0.75);
    expect(openFraction('close', 40, W)).toBe(1);
  });
});

describe('settle (criteria 9, 10)', () => {
  it('opens past SETTLE_RATIO of the width or on a flick right', () => {
    expect(settle('open', W * 0.5, 0.1, W)).toBe('open');
    expect(settle('open', W * SETTLE_RATIO, 0, W)).toBe('open');
    expect(settle('open', W * 0.3, 0.1, W)).toBe('closed');
    expect(settle('open', W * 0.2, 0.6, W)).toBe('open');
    expect(settle('open', W * 0.2, FLICK_PX_PER_MS, W)).toBe('open');
  });
  it('closes past SETTLE_RATIO of the width or on a flick left', () => {
    expect(settle('close', -W * 0.45, -0.1, W)).toBe('closed');
    expect(settle('close', -W * 0.1, -0.1, W)).toBe('open');
    expect(settle('close', -W * 0.1, -FLICK_PX_PER_MS, W)).toBe('closed');
  });
});

describe('interrupted (criterion 13)', () => {
  it('settles where the drag began', () => {
    expect(interrupted('open')).toBe('closed');
    expect(interrupted('close')).toBe('open');
  });
});

describe('velocityOf', () => {
  it('uses only the last VELOCITY_WINDOW_MS', () => {
    const samples = [
      { x: 0, t: 0 },
      { x: 10, t: 500 },
      { x: 60, t: 500 + VELOCITY_WINDOW_MS },
    ];
    expect(velocityOf(samples)).toBe(50 / VELOCITY_WINDOW_MS);
    expect(velocityOf([])).toBe(0);
    expect(velocityOf([{ x: 5, t: 1 }])).toBe(0);
  });
});
