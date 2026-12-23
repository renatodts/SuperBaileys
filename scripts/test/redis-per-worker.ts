// Redis for test files that run in parallel. A key can be given a prefix of its own, but a pub/sub
// channel belongs to the whole server, so files listening on one server would hear each other. With
// `TEST_REDIS_URLS` (comma-separated, one empty server each, as in ci.yml) every Vitest worker gets a
// server to itself; without it the files run one at a time on `TEST_REDIS_URL`.
const urls = (process.env.TEST_REDIS_URLS ?? '').split(',').filter(Boolean);

/** How many test files may run at the same time. */
export const redisWorkers = Math.max(1, urls.length);

/** Vitest `setupFiles`: runs in the worker before the test file reads the variable. */
if (process.env.VITEST_POOL_ID && urls.length > 0) {
  const url = urls[Number(process.env.VITEST_POOL_ID) - 1];
  if (!url) throw new Error(`no Redis for test worker ${process.env.VITEST_POOL_ID}`);
  process.env.TEST_REDIS_URL = url;
}
