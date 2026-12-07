import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..');

const config: NextConfig = {
  // The SDK is TypeScript source in the workspace (packages/sdk), shared with the program's tests and scripts.
  transpilePackages: ['@ballpark/sdk'],
  outputFileTracingRoot: repo,
  turbopack: { root: repo },
  // a second server beside the usual one (the local stage, scripts/local-stage.ts) builds into its own folder
  distDir: process.env.NEXT_DIST_DIR || '.next',
  poweredByHeader: false,
  reactStrictMode: true,
};

export default config;
