import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { SKELETON_MIN_MS, SkeletonClock } from '../src/skeleton-time';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

// 102-loading-skeletons criterion 9
test('an answer waits for the skeleton on screen, in the order the answers came', async () => {
  const clock = new SkeletonClock();
  const said: string[] = [];
  const answer = (name: string) => void clock.settled().then(() => said.push(name));

  answer('nothing on screen');
  await vi.advanceTimersByTimeAsync(0);
  expect(said).toEqual(['nothing on screen']);

  const leave = clock.appeared();
  await vi.advanceTimersByTimeAsync(200);
  answer('first');
  await vi.advanceTimersByTimeAsync(SKELETON_MIN_MS - 201);
  leave();
  answer('second, with the skeleton gone');
  await vi.advanceTimersByTimeAsync(0);
  expect(said).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(said.slice(1)).toEqual(['first', 'second, with the skeleton gone']);

  // one that takes the place of another goes on with its time
  clock.appeared()();
  await vi.advanceTimersByTimeAsync(SKELETON_MIN_MS);
  const page = clock.appeared();
  await vi.advanceTimersByTimeAsync(SKELETON_MIN_MS);
  page();
  const section = clock.appeared();
  answer('section');
  await vi.advanceTimersByTimeAsync(0);
  expect(said.at(-1)).toBe('section');
  section();
  await vi.advanceTimersByTimeAsync(SKELETON_MIN_MS);

  // a slow answer already gave the skeleton its time
  clock.appeared();
  await vi.advanceTimersByTimeAsync(SKELETON_MIN_MS);
  answer('slow');
  await vi.advanceTimersByTimeAsync(0);
  expect(said).toHaveLength(5);
});
