import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

// `pnpm test:mcp` (WP 5.18 PR 11): the suite MCP server end to end, from an MCP client through `suite-mcp` and the
// bridge's real socket or pipe to the real core and SQLite databases. No Docker, no network.
export default defineConfig({
  test: {
    name: 'mcp',
    root: fileURLToPath(new URL('.', import.meta.url)),
    include: ['*.test.ts'],
    // The core starts, opens SQLite files and listens on a socket for each case.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
