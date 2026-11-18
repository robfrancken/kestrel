import path from 'node:path';

import type { CoreClient } from '@suite/rpc';
import type { Page } from '@playwright/test';

import { expect, reloadApp, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { draft, saveConnection } from '../seed/connections';
import { recordClipboard, userFolder } from './helpers';

// WP 5.18 PR 6 (plan §3.8) against the real core: Settings → Agents turns the bridge on and off, lets agents read a
// local connection after the opt-in dialog says where the data goes, asks for a production connection's name and
// never offers it Writes, turns a source on, and copies a setup snippet without the token. The core serves mcp.* from
// WP 5.18's PR 2: until then the core answers UNSUPPORTED and the test skips. An agent's calls (the console's
// "MCP · <agent>" and the activity) need a real MCP client: PR 11's harness and e2e spec drive those.

const PROVIDER = 'What an agent reads is sent to its AI provider.';

/** True while the core's mcp.* are the contract's stubs. */
const pending = (core: CoreClient): Promise<boolean> =>
  core.mcp.status().then(
    () => false,
    (error: unknown) => (error as { code?: string }).code === 'UNSUPPORTED',
  );

async function openAgents(page: Page): Promise<void> {
  const { settings } = pagesFor(page);
  await settings.open();
  await settings.section('mcp');
}

const row = (page: Page, id: string, part: string) => page.getByTestId(`mcp.connection.${id}.${part}`);

test.describe('on SQLite', () => {
  test.use({ requires: ['sqlite'] });

  test(
    'Settings → Agents: the bridge, a local opt-in with Writes, a typed production opt-in, a source and a snippet',
    { tag: ['@MCP-1', '@MCP-2', '@MCP-4', '@MCP-7', '@MCP-8'] },
    async ({ page, core, pick }) => {
      test.skip(await pending(core), 'The core serves mcp.* from WP 5.18 PR 2.');
      const sqlite = async (name: string, environment: 'local' | 'production') => {
        const file = path.join(userFolder(), `${name}.sqlite`);
        await pick('database', [file]);
        return saveConnection(
          core,
          draft('sqlite', { name, file, environment, options: { create: 'true' } }),
        );
      };
      const local = await sqlite('agents-local', 'local');
      const live = await sqlite('agents-live', 'production');
      await reloadApp(page);
      const copied = await recordClipboard(page);
      await openAgents(page);

      await page.getByTestId('mcp.bridge.switch').click();
      await expect(page.getByTestId('mcp.bridge.status')).toHaveText('Listening');
      expect((await core.mcp.status()).listening).toBe(true);

      await row(page, local.id, 'read').click();
      await expect(page.getByTestId('mcp.optIn.provider')).toHaveText(PROVIDER);
      await expect(page.getByTestId('mcp.optIn.typedName')).toHaveCount(0);
      await page.getByTestId('mcp.optIn.confirm').click();
      await expect(page.getByTestId('mcp.optIn.dialog')).toBeHidden();
      await row(page, local.id, 'writes').click();
      await page.getByTestId('shell.dialog.confirm').click();
      await expect(row(page, local.id, 'writes')).toHaveAttribute('data-state', 'checked');
      expect((await core.mcp.access.list()).find((a) => a.connectionId === local.id)).toMatchObject({
        read: true,
        writes: true,
      });

      await expect(row(page, live.id, 'writes')).toBeDisabled();
      await expect(row(page, live.id, 'writesReason')).toHaveText('Not on protected connections');
      await row(page, live.id, 'read').click();
      await expect(page.getByTestId('mcp.optIn.provider')).toHaveText(PROVIDER);
      await expect(page.getByTestId('mcp.optIn.trifecta')).toBeVisible();
      await page.getByTestId('mcp.optIn.typedName').fill('agents-liv');
      await expect(page.getByTestId('mcp.optIn.confirm')).toBeDisabled();
      await page.getByTestId('mcp.optIn.typedName').fill('agents-live');
      await page.getByTestId('mcp.optIn.confirm').click();
      await expect(page.getByTestId('mcp.optIn.dialog')).toBeHidden();
      expect((await core.mcp.access.list()).find((a) => a.connectionId === live.id)).toMatchObject({
        read: true,
        writes: false,
        needsConfirm: false,
      });

      await expect(page.getByTestId('mcp.source.findings.description')).toContainText(PROVIDER);
      await page.getByTestId('mcp.source.findings').click();
      await expect(page.getByTestId('mcp.source.findings')).toHaveAttribute('data-state', 'checked');
      expect((await core.mcp.status()).sources.findings).toBe(true);

      // A test build may have no launcher to set up (the section says so); with one, Copy copies it as shown.
      const snippet = page.getByTestId('mcp.snippets.text.claudeCode');
      if (await snippet.isVisible()) {
        await page.getByTestId('mcp.snippets.copy.claudeCode').click();
        await expect.poll(copied).toEqual([await snippet.textContent()]);
        expect((await copied())[0]).not.toMatch(/token|bridge\.json/i);
      } else
        await expect(
          page.getByTestId('mcp.snippets.none').or(page.getByTestId('mcp.snippets.temporary')),
        ).toBeVisible();

      await page.getByTestId('mcp.bridge.switch').click();
      await expect(page.getByTestId('mcp.bridge.status')).toHaveText('Off');
      expect((await core.mcp.status()).listening).toBe(false);
    },
  );
});
