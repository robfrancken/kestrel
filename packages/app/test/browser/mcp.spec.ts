/// <reference types="node" />
import { fileURLToPath } from 'node:url';

import { expect, type Page } from '@playwright/test';

import { type MockApp, openApp, runFromPalette, test } from './_harness';

// WP 5.18 PR 6 (plan §3.8, MCP-2, MCP-6, MCP-8) on the mock: Settings → Agents turns the bridge on and off, never
// offers Writes on staging or production, asks for a protected connection's name and refuses a wrong one, copies a
// setup snippet without the token, and follows the core's activity and clients; the console log names the agent of an
// MCP statement. Light and dark screenshots go to test-results/. The axe screens are in a11y/screens.ts.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const PROD_EU = '0191f0a0-0000-7000-8000-000000000001';
const STAGING_SHOP = '0191f0a0-0000-7000-8000-000000000002';
const LOCAL_SQLITE = '0191f0a0-0000-7000-8000-000000000004';

async function openAgents(page: Page): Promise<void> {
  await runFromPalette(page, 'Open settings');
  await page.getByTestId('settings.sections.mcp').click();
  await expect(page.getByTestId('mcp.section')).toBeVisible();
  await expect(page.getByTestId(`mcp.connection.${LOCAL_SQLITE}`)).toBeVisible();
}

test('turns the bridge on and off, and never offers Writes on staging or production', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { scenario: 'projects', errors });
  await page.emulateMedia({ colorScheme: 'light' });
  await openAgents(page);

  const status = page.getByTestId('mcp.bridge.status');
  await expect(status).toHaveText('Off');
  await page.getByTestId('mcp.bridge.switch').click();
  await expect(status).toHaveText('Listening');
  await expect(page.getByTestId('mcp.clients.none')).toBeVisible();

  for (const id of [PROD_EU, STAGING_SHOP]) {
    await expect(page.getByTestId(`mcp.connection.${id}.writes`)).toBeDisabled();
    await expect(page.getByTestId(`mcp.connection.${id}.writesReason`)).toHaveText(
      'Not on protected connections',
    );
  }
  // A local connection's Writes waits for Read, and says so (UI clarity, pass 2).
  await expect(page.getByTestId(`mcp.connection.${LOCAL_SQLITE}.writes`)).toBeDisabled();
  await expect(page.getByTestId(`mcp.connection.${LOCAL_SQLITE}.writesReason`)).toHaveText(
    'Turn on Read for local.sqlite first',
  );
  for (const source of ['findings', 'requests', 'deploys']) {
    await expect(page.getByTestId(`mcp.source.${source}.description`)).toContainText(
      'What an agent reads is sent to its AI provider.',
    );
  }
  await page.screenshot({ path: testInfo.outputPath('agents-light.png'), fullPage: true });
  await runFromPalette(page, 'toggle theme');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.screenshot({ path: testInfo.outputPath('agents-dark.png'), fullPage: true });

  await page.getByTestId('mcp.bridge.switch').click();
  await expect(status).toHaveText('Off');
  expect(errors).toEqual([]);
});

test('asks for a protected connection’s name from the keyboard and refuses a wrong one', async ({ page }) => {
  await openApp(page, app, { scenario: 'projects' });
  await openAgents(page);

  await page.getByTestId(`mcp.connection.${PROD_EU}.read`).focus();
  await page.keyboard.press('Space');
  const dialog = page.getByTestId('mcp.optIn.dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('mcp.optIn.provider')).toHaveText(
    'What an agent reads is sent to its AI provider.',
  );
  await expect(page.getByTestId('mcp.optIn.trifecta')).toContainText('could be tricked by text in the data');
  await expect(page.getByTestId('mcp.optIn.cancel')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByTestId('mcp.optIn.typedName')).toBeFocused();
  await page.keyboard.type('prod-e');
  await expect(page.getByTestId('mcp.optIn.confirm')).toBeDisabled();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await page.keyboard.type('u');
  await expect(page.getByTestId('mcp.optIn.confirm')).toBeEnabled();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId(`mcp.connection.${PROD_EU}.read`)).toHaveAttribute('data-state', 'checked');
  await expect(page.getByTestId(`mcp.connection.${PROD_EU}.writes`)).toBeDisabled();
});

test('copies the Claude Code snippet to the clipboard, without a token', async ({ page }) => {
  await openApp(page, app);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openAgents(page);
  const text = await page.getByTestId('mcp.snippets.text.claudeCode').textContent();
  expect(text).toMatch(/^claude mcp add --scope user /);
  await page.getByTestId('mcp.snippets.copy.claudeCode').click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(text);
  expect(text).not.toMatch(/token|bridge\.json/i);
  await page.getByTestId('mcp.snippets.tab.cursor').click();
  await expect(page.getByTestId('mcp.snippets.text.cursor')).toContainText('${workspaceFolder}');
});

const fsUrl = (relative: string): string => `/@fs${fileURLToPath(new URL(relative, import.meta.url))}`;

type MockWindow = Window & {
  __mcpMock?: {
    state: {
      events: { broadcast(name: string, payload: unknown): void };
      console(entry: Record<string, unknown>): void;
    };
  };
};

/**
 * The app on a mock core created in the page, so the test can send what the core sends once an agent connects
 * (`mcp.changed` with clients, `mcp.activity`, an `mcp` console entry): the mock has no bridge, so it never does.
 * local.sqlite is the active connection.
 */
async function openWithPageMock(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname === '/' || url.pathname === '/index.html',
    async (route) => {
      const response = await route.fetch();
      const html = (await response.text()).replace(
        /<script type="module" src="[^"]*main\.ts"><\/script>/,
        `<script type="module">
          import '${fsUrl('../../../ui-kit/src/styles.css')}';
          import { createMockCore } from '${fsUrl('../../../mock-core/src/index.ts')}';
          import { messagePortTransport } from '${fsUrl('../../../rpc/src/index.ts')}';
          import { mountApp } from '/src/index.ts';
          const mock = createMockCore({ storage: localStorage });
          const { port1, port2 } = new MessageChannel();
          mock.connect(messagePortTransport(port2));
          await mountApp('#app', { transport: messagePortTransport(port1), preload: null });
          window.__mcpMock = mock;
        </script>`,
      );
      await route.fulfill({ response, body: html });
    },
  );
  await page.goto(`${app.url}?scenario=default`);
  await page.evaluate((connectionId) => {
    localStorage.clear();
    const layout = {
      sidebarWidth: 260,
      rightPanel: { open: false, width: 320, view: null },
      bottomPanel: { open: false, height: 200, view: null },
    };
    const workspace = {
      windowId: 'browser',
      activeApplet: 'database',
      database: {
        activeConnectionId: connectionId,
        connections: [{ connectionId, tabs: [], activeTabId: null, database: null, schema: null }],
        layout,
      },
      applets: {},
    };
    localStorage.setItem('suite.mock.v1.default.workspaces', JSON.stringify([workspace]));
  }, LOCAL_SQLITE);
  await page.reload();
  await page.waitForFunction(() => '__mcpMock' in window);
}

const broadcast = (page: Page, name: string, payload: unknown): Promise<void> =>
  page.evaluate(([event, body]) => (window as MockWindow).__mcpMock!.state.events.broadcast(event, body), [
    name,
    payload,
  ] as const);

test('follows the activity and the connected agents, and the console names the agent', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openWithPageMock(page);
  await page.getByTestId('shell.home').waitFor();
  const mac = await page.evaluate(() => /Mac/.test(navigator.userAgent));
  await page.keyboard.press(mac ? 'Meta+Alt+1' : 'Control+Alt+1');
  await expect(page.getByTestId('shell.workspace')).toBeVisible();
  await openAgents(page);
  await page.getByTestId('mcp.bridge.switch').click();
  await expect(page.getByTestId('mcp.bridge.status')).toHaveText('Listening');
  await expect(page.getByTestId('mcp.activity.empty')).toBeVisible();

  const at = new Date().toISOString();
  const status = {
    enabled: true,
    listening: true,
    clients: [{ name: 'claude-code', version: '2.1.0', project: null, connectedAt: at }],
    sources: { findings: false, requests: false, deploys: false },
    launcher: null,
  };
  await broadcast(page, 'mcp.changed', status);
  await expect(page.getByTestId('mcp.client')).toContainText('claude-code');
  await expect(page.getByTestId('mcp.client')).toContainText('No Project');

  const call = (id: string, extra: Record<string, unknown>) => ({
    id,
    at,
    agent: 'claude-code',
    projectId: null,
    tool: 'run_query',
    target: 'local.sqlite',
    status: 'ok',
    reason: null,
    ms: 8,
    ...extra,
  });
  await broadcast(page, 'mcp.activity', call('a1', {}));
  await broadcast(
    page,
    'mcp.activity',
    call('a2', { tool: 'describe_table', status: 'refused', reason: 'notVisible', target: 'prod-eu' }),
  );
  const rows = page.getByTestId('mcp.activity.row');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('describe_table');
  await expect(rows.first()).toContainText('Not turned on for agents');
  await expect(rows.nth(1)).toContainText('run_query');

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings.dialog')).toBeHidden();
  await page.keyboard.press('ControlOrMeta+Shift+L');
  await expect(page.getByTestId('console-log.panel')).toBeVisible();
  await page.evaluate((connectionId) => {
    (window as MockWindow).__mcpMock!.state.console({
      connectionId,
      sessionKey: 'job:mcp:1',
      origin: 'mcp',
      agent: 'claude-code',
      sql: 'SELECT count(*) FROM customers',
      startedAt: new Date().toISOString(),
      durationMs: 4,
      status: 'ok',
      rowCount: 1,
      rowsAffected: null,
      error: null,
    });
  }, LOCAL_SQLITE);
  await expect(page.getByTestId('console-log.entry.origin')).toHaveText('MCP · claude-code');
  await page.getByTestId('console-log.filter.origin').selectOption('mcp');
  await expect(page.getByTestId('console-log.entry')).toHaveCount(1);
  expect(errors).toEqual([]);
});
