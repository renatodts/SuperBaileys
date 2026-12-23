import { defineConfig } from 'vitest/config';
import { redisWorkers } from '../../scripts/test/redis-per-worker.js';

export default defineConfig({
  test: {
    globalSetup: '../../packages/db/test/global-setup.ts',
    setupFiles: '../../scripts/test/redis-per-worker.ts',
    maxWorkers: redisWorkers,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
