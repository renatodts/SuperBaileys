import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { SKELETON_MIN_MS, SkeletonClock } from '../src/skeleton-time';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

// 102-loading-skeletons criteria 12 to 14
test('only the skeletons of a new page or tab hold the answers, in the order they came', async () => {
  const clock = new SkeletonClock();
  const said: string[] = [];
  const answer = (name: string) => void clock.settled().then(() => said.push(name));
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  // the page that opened: its list and its chat together
  clock.navigated('page');
  await pass(200);
  const list = clock.appeared();
  expect([list.held, clock.appeared().held]).toEqual([true, true]);
  await pass(100);
  answer('first');
  await pass(SKELETON_MIN_MS.page - 101);
  list.left();
  answer('second');
  await pass(0);
  expect(said).toEqual([]);
  await pass(1);
  expect(said).toEqual(['first', 'second']);

  // another chat on the same page, some time later
  await pass(100);
  expect(clock.appeared().held).toBe(false);
  answer('chat');
  await pass(0);
  expect(said.at(-1)).toBe('chat');

  // another page, a part of it in the place of the first skeleton, and a tab
  clock.navigated('page');
  const whole = clock.appeared();
  expect(whole.held).toBe(true);
  await pass(200);
  whole.left();
  expect(clock.appeared().held).toBe(true);
  answer('part');
  await pass(SKELETON_MIN_MS.page - 201);
  expect(said.at(-1)).toBe('chat');
  await pass(1);
  expect(said.at(-1)).toBe('part');
  clock.navigated('tab');
  expect(clock.appeared().held).toBe(true);
  answer('tab');
  await pass(SKELETON_MIN_MS.tab - 1);
  expect(said.at(-1)).toBe('part');
  await pass(1);
  expect(said.at(-1)).toBe('tab');

  // a tab that had nothing to load does not hold what is opened later
  clock.navigated('tab');
  await pass(300);
  expect(clock.appeared().held).toBe(false);
});
