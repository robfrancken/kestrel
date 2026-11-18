import { brand } from '@suite/brand';
import type { McpLauncher } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { setupSnippets } from '#core/mcp-bridge/snippets';
import { useBridge } from './harness';

// WP 5.18 PR 5 (MCP-7): the launcher main hands the core shows in mcp.status, and mcp.snippets builds this computer's
// snippets from it; a core started without one has none.

const LAUNCHER: McpLauncher = {
  command: `/Applications/${brand.name}.app/Contents/MacOS/${brand.name}`,
  args: [
    `/Applications/${brand.name}.app/Contents/Resources/mcp/${brand.executableName}-mcp.js`,
    '--data-dir',
    '/d',
  ],
  env: { ELECTRON_RUN_AS_NODE: '1' },
  temporary: false,
};

describe('the launcher from main', () => {
  const f = useBridge({ launcher: LAUNCHER });

  it('shows in mcp.status, and the snippets are built from it for this OS', async () => {
    await expect(f.app.mcp.status()).resolves.toMatchObject({ launcher: LAUNCHER });
    await expect(f.app.mcp.snippets()).resolves.toEqual(
      setupSnippets(LAUNCHER, brand.executableName, process.platform),
    );
  });

  it('none without a launcher', async () => {
    f.restart({});
    await expect(f.app.mcp.status()).resolves.toMatchObject({ launcher: null });
    await expect(f.app.mcp.snippets()).resolves.toEqual([]);
  });
});
