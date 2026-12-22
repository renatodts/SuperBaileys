import { vi } from 'vitest';

/**
 * Runs `fn` with the clock kept inside the minute it starts in. `withinRate` counts by the minute
 * of the clock, so a burst that a slow machine carries over the turn is counted in two windows and
 * never reaches the limit.
 */
export async function inOneMinute<T>(fn: () => Promise<T>): Promise<T> {
  const real = Date.now.bind(Date);
  const last = (Math.floor(real() / 60_000) + 1) * 60_000 - 1;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => Math.min(real(), last));
  try {
    return await fn();
  } finally {
    clock.mockRestore();
  }
}
