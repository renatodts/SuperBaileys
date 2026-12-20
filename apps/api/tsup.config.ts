import { cpSync } from 'node:fs';
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/main.ts', 'src/cli/wa.ts', 'src/cli/accounts.ts'],
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  clean: true,
  // Workspace packages are bundled; their third-party deps are listed in this package.json.
  noExternal: [/^@superbaileys\//],
  onSuccess: async () => {
    cpSync('../../packages/db/migrations', 'dist/migrations', { recursive: true });
  },
});
