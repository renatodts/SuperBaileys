import { describe, expect, it } from 'vitest';
import { type Box, placeTourCard, stepToShow, TOUR_EDGE } from '../src/tour-place';

const card = { width: 320, height: 180 };
const pc = { width: 1280, height: 800 };
const phone = { width: 390, height: 844 };
const covers = (a: Box, b: Box) =>
  a.left < b.left + b.width &&
  b.left < a.left + a.width &&
  a.top < b.top + b.height &&
  b.top < a.top + a.height;

describe('placeTourCard', () => {
  it.each([
    ['a menu item at the left', { left: 20, top: 200, width: 170, height: 44 }, pc],
    ['the profile at the bottom', { left: 20, top: 740, width: 120, height: 40 }, pc],
    ['a tall panel at the right', { left: 620, top: 20, width: 640, height: 760 }, pc],
    ['a button at the top right', { left: 1160, top: 40, width: 100, height: 40 }, pc],
    ['a row at the top of a phone', { left: 10, top: 120, width: 370, height: 44 }, phone],
    ['a row at the end of a phone', { left: 10, top: 780, width: 370, height: 44 }, phone],
  ])('%s: beside it, whole and inside the window', (_name, target, view) => {
    const at = placeTourCard(target, card, view);
    expect(covers(at, target)).toBe(false);
    expect(at.left).toBeGreaterThanOrEqual(TOUR_EDGE);
    expect(at.top).toBeGreaterThanOrEqual(TOUR_EDGE);
    expect(at.left + card.width).toBeLessThanOrEqual(view.width - TOUR_EDGE);
    expect(at.top + card.height).toBeLessThanOrEqual(view.height - TOUR_EDGE);
  });

  it('goes over a light that takes the whole window, and to the middle with none', () => {
    const all = { left: 0, top: 0, width: 390, height: 844 };
    expect(placeTourCard(all, card, phone)).toMatchObject({ left: 35, top: TOUR_EDGE });
    expect(placeTourCard(null, card, pc)).toMatchObject({ left: 480, top: 310 });
  });
});

describe('stepToShow', () => {
  const all = ['a', 'b', 'c', 'd'];
  it('stays, moves to the next that can be lit, or ends at the last', () => {
    expect(stepToShow(all, ['a', 'b'], 'b')).toBe('b');
    expect(stepToShow(all, ['a', 'd'], 'b')).toBe('d');
    expect(stepToShow(all, ['a', 'b'], 'c')).toBe('b');
    expect(stepToShow(all, [], 'c')).toBeNull();
  });
});
