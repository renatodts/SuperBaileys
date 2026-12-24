import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const config: NextConfig = {
  output: 'standalone',
  // Shared components are TS source (AD-008, AD-054).
  transpilePackages: ['@superbaileys/bot-engine', '@superbaileys/ui'],
  outputFileTracingRoot: fileURLToPath(new URL('../..', import.meta.url)),
  // Compression would buffer the Server-Sent Events the /api proxy streams (AD-016); a reverse
  // proxy in front can compress instead.
  compress: false,
  // Links kept from v0.1.0 (118-workspaces-only criterion 19).
  redirects: async () =>
    [
      ['company', 'workspace'],
      ['companyId', 'workspaceId'],
    ].map(([old, now]) => ({
      source: '/:path(settings|sales|contacts|bots|numbers|team)/:rest*',
      has: [{ type: 'query' as const, key: old as string, value: '(?<picked>[\\w-]+)' }],
      missing: [{ type: 'query' as const, key: now as string }],
      destination: `/:path/:rest*?${now}=:picked`,
      permanent: false,
    })),
};

export default config;
