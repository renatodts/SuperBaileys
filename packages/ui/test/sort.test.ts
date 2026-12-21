import { describe, expect, it } from 'vitest';
import {
  AUTO_SCROLL_EDGE_PX,
  AUTO_SCROLL_MAX_PX,
  afterOf,
  autoScrollStep,
  boardDrop,
  boardKeyMove,
  DRAG_START_PX,
  dragStarted,
  dropIndex,
  keyMove,
  moveItem,
} from '../src/sort';

// 41-base-components criteria 2, 3, 16 (AD-057).

describe('dragStarted', () => {
  it('needs more than DRAG_START_PX of movement, so a click never drags', () => {
    expect(dragStarted(0, 0)).toBe(false);
    expect(dragStarted(DRAG_START_PX, 0)).toBe(false);
    expect(dragStarted(0, DRAG_START_PX + 1)).toBe(true);
    expect(dragStarted(5, 5)).toBe(true);
  });
});

describe('moveItem', () => {
  it('moves one item and keeps the rest in order', () => {
    expect(moveItem(['A', 'B', 'C', 'D'], 3, 0)).toEqual(['D', 'A', 'B', 'C']);
    expect(moveItem(['A', 'B', 'C', 'D'], 0, 3)).toEqual(['B', 'C', 'D', 'A']);
    expect(moveItem(['A', 'B', 'C', 'D'], 1, 1)).toEqual(['A', 'B', 'C', 'D']);
  });
  it('clamps the target and ignores a bad source', () => {
    expect(moveItem(['A', 'B'], 0, 9)).toEqual(['B', 'A']);
    expect(moveItem(['A', 'B'], 1, -3)).toEqual(['B', 'A']);
    expect(moveItem(['A', 'B'], 5, 0)).toEqual(['A', 'B']);
  });
});

describe('dropIndex', () => {
  // four rows of 40 px: midpoints 20, 60, 100, 140
  const mids = [20, 60, 100, 140];
  it('lands under every other row whose midpoint is above the pointer', () => {
    expect(dropIndex(10, mids, 3)).toBe(0);
    expect(dropIndex(70, mids, 3)).toBe(2);
    expect(dropIndex(150, mids, 0)).toBe(3);
  });
  it('a row dragged less than half a row stays in place', () => {
    expect(dropIndex(75, mids, 1)).toBe(1);
    expect(dropIndex(45, mids, 1)).toBe(1);
  });
});

describe('keyMove', () => {
  it('moves one place with the arrows and to the ends with Home and End', () => {
    expect(keyMove(2, 'ArrowUp', 5)).toBe(1);
    expect(keyMove(2, 'ArrowLeft', 5)).toBe(1);
    expect(keyMove(2, 'ArrowDown', 5)).toBe(3);
    expect(keyMove(2, 'ArrowRight', 5)).toBe(3);
    expect(keyMove(2, 'Home', 5)).toBe(0);
    expect(keyMove(2, 'End', 5)).toBe(4);
  });
  it('stops at the ends and ignores other keys', () => {
    expect(keyMove(0, 'ArrowUp', 5)).toBe(0);
    expect(keyMove(4, 'ArrowDown', 5)).toBe(4);
    expect(keyMove(2, 'a', 5)).toBeNull();
    expect(keyMove(2, ' ', 5)).toBeNull();
  });
});

describe('afterOf', () => {
  it('names the item the moved one follows, null when first', () => {
    const ids = ['A', 'B', 'C', 'D'];
    expect(afterOf(ids, 3, 0)).toBeNull();
    expect(afterOf(ids, 0, 3)).toBe('D');
    expect(afterOf(ids, 3, 1)).toBe('A');
    expect(afterOf(ids, 1, 1)).toBe('A');
  });
});

describe('autoScrollStep', () => {
  it('scrolls up near the top edge and down near the bottom edge, faster at the edge', () => {
    expect(autoScrollStep(400, 0, 800)).toBe(0);
    expect(autoScrollStep(0, 0, 800)).toBe(-AUTO_SCROLL_MAX_PX);
    expect(autoScrollStep(800, 0, 800)).toBe(AUTO_SCROLL_MAX_PX);
    const half = autoScrollStep(AUTO_SCROLL_EDGE_PX / 2, 0, 800);
    expect(half).toBeLessThan(0);
    expect(half).toBeGreaterThan(-AUTO_SCROLL_MAX_PX);
    expect(autoScrollStep(AUTO_SCROLL_EDGE_PX + 1, 0, 800)).toBe(0);
    // a finger above the container still scrolls at full speed
    expect(autoScrollStep(-50, 0, 800)).toBe(-AUTO_SCROLL_MAX_PX);
  });
  it('shrinks the edge zone in a short container so its middle never scrolls', () => {
    expect(autoScrollStep(45, 0, 90)).toBe(0);
    expect(autoScrollStep(2, 0, 90)).toBeLessThan(0);
  });
});

describe('board drag (48-screen-layout criteria 34-36)', () => {
  const cols = [
    { left: 0, right: 100, mids: [10, 30, 50] },
    { left: 120, right: 220, mids: [10, 30] },
    { left: 240, right: 340, mids: [] },
  ];

  it('lands in the column under the pointer, or the nearest one between columns', () => {
    expect(boardDrop(150, 20, cols, { col: 0, index: 0 })).toEqual({ col: 1, index: 1 });
    expect(boardDrop(110, 40, cols, { col: 0, index: 0 })).toEqual({ col: 0, index: 1 });
    expect(boardDrop(118, 40, cols, { col: 0, index: 0 })).toEqual({ col: 1, index: 2 });
    expect(boardDrop(500, 0, cols, { col: 0, index: 0 })).toEqual({ col: 2, index: 0 });
    expect(boardDrop(10, 0, [], { col: 0, index: 0 })).toBeNull();
  });

  it('skips the dragged card in its own column only', () => {
    // the card drawn at index 0 of column 0: the other two midpoints count
    expect(boardDrop(50, 60, cols, { col: 0, index: 0 })).toEqual({ col: 0, index: 2 });
    expect(boardDrop(170, 60, cols, { col: 0, index: 0 })).toEqual({ col: 1, index: 2 });
  });

  it('moves a picked card with the keys, clamped to the columns', () => {
    const lengths = [2, 3, 0];
    expect(boardKeyMove({ col: 0, index: 1 }, 'ArrowUp', lengths)).toEqual({ col: 0, index: 0 });
    expect(boardKeyMove({ col: 0, index: 0 }, 'ArrowUp', lengths)).toEqual({ col: 0, index: 0 });
    expect(boardKeyMove({ col: 0, index: 2 }, 'ArrowDown', lengths)).toEqual({ col: 0, index: 2 });
    expect(boardKeyMove({ col: 0, index: 2 }, 'ArrowRight', lengths)).toEqual({ col: 1, index: 2 });
    expect(boardKeyMove({ col: 1, index: 3 }, 'ArrowRight', lengths)).toEqual({ col: 2, index: 0 });
    expect(boardKeyMove({ col: 2, index: 0 }, 'ArrowRight', lengths)).toEqual({ col: 2, index: 0 });
    expect(boardKeyMove({ col: 1, index: 3 }, 'ArrowLeft', lengths)).toEqual({ col: 0, index: 2 });
    expect(boardKeyMove({ col: 0, index: 0 }, 'ArrowLeft', lengths)).toEqual({ col: 0, index: 0 });
    expect(boardKeyMove({ col: 1, index: 2 }, 'Home', lengths)).toEqual({ col: 1, index: 0 });
    expect(boardKeyMove({ col: 1, index: 0 }, 'End', lengths)).toEqual({ col: 1, index: 3 });
    expect(boardKeyMove({ col: 1, index: 0 }, 'x', lengths)).toBeNull();
  });
});
