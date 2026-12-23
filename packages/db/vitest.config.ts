import { defineConfig } from 'vitest/config';

// Each file has a database of its own, copied from one template (test/helpers.ts), so files run in
// parallel. At most 4: each opens several connections, and Postgres takes 100.
export default defineConfig({
  test: {
    globalSetup: './test/global-setup.ts',
    maxWorkers: 4,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
