import { defineConfig } from 'vitest/config';

// `pnpm ci:check` (20-e2e-ci, AD-040): tests of the CI scripts (deploy gate, flaky summary).
export default defineConfig({
  test: { include: ['scripts/ci/**/*.test.ts'], root: '.' },
});
