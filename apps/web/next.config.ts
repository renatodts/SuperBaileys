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
};

export default config;
