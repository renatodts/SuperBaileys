import { defineConfig } from 'vitest/config';

// `pnpm docs:check` (19-agent-docs, AD-039): the doc checks for agents.
export default defineConfig({
  test: { include: ['scripts/docs/**/*.test.ts'], root: '.' },
});
