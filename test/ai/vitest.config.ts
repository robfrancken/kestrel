import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

// `pnpm test:ai` (WP 5.16 PR 9): AI end to end, over RPC, from a window to the real core, its SQLite databases and a
// local provider on loopback that speaks both dialects. No Docker, no real provider, nothing beyond this computer.
export default defineConfig({
  test: {
    name: 'ai',
    root: fileURLToPath(new URL('.', import.meta.url)),
    include: ['*.test.ts'],
    // The core starts and opens SQLite files for each case.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
