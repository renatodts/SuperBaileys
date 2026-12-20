import { defineConfig } from 'vitest/config';

// Test files share one Postgres server and the cluster-wide app role: run them one at a time.
export default defineConfig({
  test: { fileParallelism: false, testTimeout: 30_000, hookTimeout: 60_000 },
});
