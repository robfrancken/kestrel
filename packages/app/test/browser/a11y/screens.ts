import { expect, type Page } from '@playwright/test';
import type { Settings } from '@suite/contracts';

import { runFromPalette } from '../_harness';

// The main screens of the app in mock mode (WP 3.6 Task 1), each reached with data and in the state a user sees it
// in: open menus and dialogs included. Shared by the axe audit and the scaling and motion specs.

export const PROD_EU = '0191f0a0-0000-7000-8000-000000000001';
export const LOCAL_SQLITE = '0191f0a0-0000-7000-8000-000000000004';

/** Opens a connection from Open Anything; answers SSH host-key prompts and the password prompt when asked. */
export async function openConnection(page: Page, name: string, id: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+P');
  await expect(page.getByTestId('openAnything.input')).toBeFocused();
  await page.keyboard.type(name);
  await expect(page.getByTestId(`openAnything.item.connection.${id}`)).toBeVisible();
  await page.keyboard.press('Enter');
  const header = page.getByTestId('explorer.header.name');
  const hostKey = page.getByTestId('connections.prompt.hostKey.acceptOnce');
  const secret = page.getByTestId('connections.prompt.secret.input');
  for (let i = 0; i < 10; i++) {
    await expect(header.or(hostKey).or(secret).first()).toBeVisible();
    if (await hostKey.isVisible()) {
      await hostKey.focus();
      await page.keyboard.press('Enter');
      await expect(hostKey).toBeHidden();
    } else if (await secret.isVisible()) {
      await secret.focus();
      await page.keyboard.type('password');
      await page.keyboard.press('Enter');
      await expect(secret).toBeHidden();
    } else break;
  }
  await expect(header).toHaveText(name);
}

export const openSqlite = (page: Page): Promise<void> => openConnection(page, 'local.sqlite', LOCAL_SQLITE);

/** Opens a table's data from Open Anything. */
export async function openTable(page: Page, name: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+P');
  await expect(page.getByTestId('openAnything.input')).toBeFocused();
  await page.keyboard.type(name);
  await expect(page.locator('[data-testid^="openAnything.item."]').first()).toContainText(name);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tableBrowser.tab')).toBeVisible();
  await expect(cell(page, 0).first()).toBeVisible();
}

export const cell = (page: Page, row: number) => page.locator(`[data-row="${row}"] [role="gridcell"]`);

/** A query tab with `sql` run, its results shown. */
export async function runQuery(page: Page, sql: string): Promise<void> {
  await runFromPalette(page, 'New query tab');
  const editor = page.locator('[data-testid="query.editor"] .cm-content');
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type(sql);
  await page.keyboard.press('ControlOrMeta+Shift+Enter');
  await expect(
    page.locator('[data-testid^="query.result."] [data-testid="grid.root"]').first(),
  ).toBeVisible();
}

export interface Screen {
  name: string;
  /** The mock scenario to open the app with (default: `default`). */
  scenario?: string;
  /** Settings the app starts with, besides the theme. */
  settings?: Partial<Settings>;
  /** Reaches the screen from a freshly opened app. */
  open(page: Page): Promise<void>;
}

/** A production query tab with a write typed and run: the safety confirmation opens. */
export async function openProductionConfirmation(page: Page): Promise<void> {
  await openConnection(page, 'prod-eu', PROD_EU);
  await runFromPalette(page, 'New query tab');
  const editor = page.locator('[data-testid="query.editor"] .cm-content');
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type("UPDATE orders SET status = 'paid' WHERE id = 1;");
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByTestId('safety.confirm.dialog')).toBeVisible({ timeout: 20_000 });
}

/**
 * The Projects page on shop, the healthy Project with its three environments: Home's All Projects link runs Manage
 * Projects (labs.projects on), which opens the list, and its shop row opens shop's page.
 */
export async function openProjectOverview(page: Page): Promise<void> {
  await page.getByTestId('shell.rail.home').click();
  await page.getByTestId('home.link.projects').click();
  await expect(page.getByTestId('projects.list')).toBeVisible();
  // shop's id in the mock's projects scenario.
  await page.getByTestId('projects.overview.project.0191f0a0-0000-7000-8000-00000000b001').click();
  await expect(page.getByTestId('projects.overview.name')).toHaveText('shop');
}

/** Settings → Agents (WP 5.18) with the bridge on and the connections loaded. */
async function openAgents(page: Page): Promise<void> {
  await runFromPalette(page, 'Open settings');
  await page.getByTestId('settings.sections.mcp').click();
  await expect(page.getByTestId(`mcp.connection.${LOCAL_SQLITE}`)).toBeVisible();
  await page.getByTestId('mcp.bridge.switch').click();
  await expect(page.getByTestId('mcp.bridge.status')).toHaveText('Listening');
}

/** Settings → AI (WP 5.16) on the `ai` scenario: AI on, Anthropic and a local Ollama, the connections loaded. */
async function openAiSettings(page: Page): Promise<void> {
  await runFromPalette(page, 'Open settings');
  await page.getByTestId('settings.sections.ai').click();
  await expect(page.getByTestId(`ai-settings.connection.${LOCAL_SQLITE}`)).toBeVisible();
}

export const SCREENS: Screen[] = [
  {
    // WP 5.14 (PANE-5): a table and a query side by side, the query's pane active.
    name: 'two panes',
    open: async (page) => {
      await openSqlite(page);
      await openTable(page, 'customers');
      await runQuery(page, 'select 1');
      await page.keyboard.press('ControlOrMeta+\\');
      await expect(page.getByTestId('shell.pane.2')).toBeVisible();
    },
  },
  {
    name: 'home',
    open: async (page) => {
      await page.keyboard.press('ControlOrMeta+Alt+0');
      await expect(page.locator('[data-testid^="home.card.connection."]').first()).toBeVisible();
    },
  },
  {
    name: 'welcome',
    open: async (page) => {
      await expect(page.getByTestId('connections.welcome')).toBeVisible();
    },
  },
  {
    name: 'connection form',
    open: async (page) => {
      await runFromPalette(page, 'New connection');
      await expect(page.getByTestId('connections.form')).toBeVisible();
    },
  },
  {
    name: 'opening prompt',
    open: async (page) => {
      await page.keyboard.press('ControlOrMeta+P');
      await expect(page.getByTestId('openAnything.input')).toBeFocused();
      await page.keyboard.type('prod-eu');
      await expect(page.getByTestId(`openAnything.item.connection.${PROD_EU}`)).toBeVisible();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('connections.prompt.hostKey.acceptOnce')).toBeVisible({
        timeout: 20_000,
      });
    },
  },
  {
    name: 'explorer',
    open: async (page) => {
      await openConnection(page, 'prod-eu', PROD_EU);
      await expect(page.locator('[data-testid^="explorer.node.table."]').first()).toBeVisible();
    },
  },
  {
    name: 'open anything',
    open: async (page) => {
      await openSqlite(page);
      await page.keyboard.press('ControlOrMeta+P');
      await expect(page.getByTestId('openAnything.input')).toBeFocused();
      await page.keyboard.type('cust');
      await expect(page.locator('[data-testid^="openAnything.item."]').first()).toBeVisible();
    },
  },
  {
    name: 'table browser with filters',
    open: async (page) => {
      await openSqlite(page);
      await openTable(page, 'customers');
      await runFromPalette(page, 'Toggle filters');
      await page.getByTestId('tableBrowser.filters.add').click();
      await expect(page.locator('[data-testid^="tableBrowser.filters.value."]').first()).toBeVisible();
    },
  },
  {
    name: 'table browser filter SQL',
    open: async (page) => {
      await openSqlite(page);
      await openTable(page, 'customers');
      await runFromPalette(page, 'Toggle filters');
      await page.getByTestId('tableBrowser.filters.showSql').click();
      await expect(page.getByTestId('tableBrowser.filters.sqlPreview')).toContainText('SELECT');
    },
  },
  {
    name: 'table browser row detail',
    open: async (page) => {
      await openSqlite(page);
      await openTable(page, 'customers');
      await cell(page, 0).nth(1).click();
      await runFromPalette(page, 'Toggle row detail');
      await expect(page.getByTestId('rowDetail.panel')).toBeVisible();
    },
  },
  {
    name: 'table browser review',
    open: async (page) => {
      await openSqlite(page);
      await openTable(page, 'customers');
      await cell(page, 0).nth(1).dblclick();
      await page.keyboard.press('ControlOrMeta+A');
      await page.keyboard.type('Changed');
      await page.keyboard.press('Enter');
      await page.getByTestId('tableBrowser.toolbar.review').click();
      await expect(page.getByTestId('edits.review')).toBeVisible();
    },
  },
  {
    name: 'query results',
    open: async (page) => {
      await openSqlite(page);
      await runQuery(page, 'SELECT * FROM customers;');
    },
  },
  {
    name: 'query messages',
    open: async (page) => {
      await openSqlite(page);
      await runQuery(page, 'SELECT * FROM customers;');
      await page.getByTestId('query.results.tab.messages').click();
      await expect(page.getByTestId('query.messages')).toBeVisible();
    },
  },
  {
    // WP 5.9: the Plan sub-tab with a highlight and the details of the highlighted step open.
    name: 'query plan',
    open: async (page) => {
      await openSqlite(page);
      await runFromPalette(page, 'New query tab');
      const editor = page.locator('[data-testid="query.editor"] .cm-content');
      await expect(editor).toBeVisible();
      await editor.click();
      await page.keyboard.type('SELECT * FROM orders ORDER BY id;');
      await page.keyboard.press('ControlOrMeta+Alt+E');
      await expect(page.getByTestId('query.plan.tree')).toBeVisible();
      await page.getByTestId('query.plan.row.n3').click();
      await expect(page.getByTestId('query.plan.details.highlight.seqScanLarge')).toBeVisible();
    },
  },
  {
    // WP 5.9: the plan as a flame graph.
    name: 'query plan flame graph',
    settings: { 'explain.layout': 'flame' },
    open: async (page) => {
      await openSqlite(page);
      await runFromPalette(page, 'New query tab');
      const editor = page.locator('[data-testid="query.editor"] .cm-content');
      await expect(editor).toBeVisible();
      await editor.click();
      await page.keyboard.type('SELECT * FROM orders ORDER BY id;');
      await page.keyboard.press('ControlOrMeta+Alt+E');
      await expect(page.getByTestId('query.plan.flame')).toBeVisible();
    },
  },
  {
    // WP 5.10: the Sessions view with a blocked chain, a session selected.
    name: 'server activity',
    open: async (page) => {
      await openConnection(page, 'prod-eu', PROD_EU);
      await runFromPalette(page, 'Server activity');
      const blocked = page.locator('[data-testid="serverActivity.sessions.row"][data-process-id="4102"]');
      await expect(blocked).toHaveAttribute('aria-level', '2');
      await blocked.click();
      await expect(page.getByTestId('serverActivity.detail.query')).toBeVisible();
    },
  },
  {
    // WP 5.11: the Users & roles tab on prod-eu, shop_app selected with its privileges matrix and a grant staged.
    name: 'users and roles',
    open: async (page) => {
      await openConnection(page, 'prod-eu', PROD_EU);
      await runFromPalette(page, 'Users & roles');
      await page.locator('[data-testid="users.list.row"]', { hasText: 'shop_app' }).click();
      await page.getByTestId('users.detail.privileges').click();
      await page.getByTestId('users.matrix.cell').first().click();
      await expect(page.getByTestId('users.changes.row')).toHaveCount(1);
    },
  },
  {
    // WP 5.8 (ERD-4): the diagram of prod-eu's public schema, a table focused and its details open.
    name: 'er diagram',
    open: async (page) => {
      await openConnection(page, 'prod-eu', PROD_EU);
      await runFromPalette(page, 'Show ER diagram');
      await expect(page.getByTestId('erDiagram.root')).toHaveAttribute('data-status', 'ready');
      await page.getByTestId('erDiagram.list.search').fill('orders');
      await page.getByTestId('erDiagram.list.search').press('Enter');
      await expect(page.getByTestId('erDiagram.details.name')).toHaveText('orders');
    },
  },
  {
    // WP 5.15 (CHART-4): a bar chart of the orders by status, its settings open and the cursor on a bar.
    name: 'chart',
    open: async (page) => {
      await openSqlite(page);
      await runQuery(page, 'SELECT * FROM orders');
      await page.locator('[data-testid$=".action.charts.show"]').first().click();
      await expect(page.getByTestId('charts.view')).toHaveAttribute('data-status', 'ready', {
        timeout: 20_000,
      });
      await page.getByTestId('charts.config.x').selectOption('status');
      await page.getByTestId('charts.config.type.bar').click();
      await page.getByTestId('charts.config.aggregate').selectOption('sum');
      await expect(page.getByTestId('charts.plot')).toHaveAttribute('data-type', 'bar');
      await page.getByTestId('charts.plot').focus();
      await page.keyboard.press('ArrowRight');
      await expect(page.getByTestId('charts.plot.tooltip')).toBeVisible();
    },
  },
  {
    name: 'query parameter values',
    open: async (page) => {
      await openSqlite(page);
      await runFromPalette(page, 'New query tab');
      const editor = page.locator('[data-testid="query.editor"] .cm-content');
      await editor.click();
      await page.keyboard.type('SELECT :name AS a, ? AS b');
      // The editor's completion list, still open from typing, isn't this screen's.
      await page.keyboard.press('Escape');
      await page.keyboard.press('ControlOrMeta+Enter');
      await expect(page.getByTestId('query.params.dialog')).toBeVisible();
    },
  },
  {
    name: 'query history',
    open: async (page) => {
      await openSqlite(page);
      await runQuery(page, 'SELECT * FROM customers;');
      await runFromPalette(page, 'Show query history');
      await expect(page.getByTestId('history.panel')).toBeVisible();
    },
  },
  {
    name: 'saved queries',
    open: async (page) => {
      await openSqlite(page);
      await runFromPalette(page, 'Show saved queries');
      await expect(page.getByTestId('saved-queries.panel')).toBeVisible();
    },
  },
  {
    name: 'snippets panel with a library',
    settings: {
      'snippets.library': [
        {
          id: 'screen-1',
          name: 'Select all',
          prefix: 'selall',
          description: 'Every column of a table, limited',
          body: 'SELECT * FROM ${1:table} LIMIT ${2:100};',
          connectionId: LOCAL_SQLITE,
        },
        {
          id: 'screen-2',
          name: 'Count rows',
          prefix: 'count',
          description: '',
          body: 'SELECT count(*) FROM ${1:table};',
          connectionId: null,
        },
      ],
    },
    open: async (page) => {
      await openSqlite(page);
      await runFromPalette(page, 'Show snippets');
      await expect(page.getByTestId('snippets.item.screen-1')).toBeVisible();
    },
  },
  {
    name: 'snippet dialog',
    open: async (page) => {
      await openSqlite(page);
      await runFromPalette(page, 'New snippet');
      await expect(page.getByTestId('snippets.dialog')).toBeVisible();
    },
  },
  {
    name: 'console log',
    open: async (page) => {
      await openSqlite(page);
      await runQuery(page, 'SELECT * FROM customers;');
      await runFromPalette(page, 'Toggle console log');
      await expect(page.getByTestId('console-log.panel')).toBeVisible();
    },
  },
  {
    name: 'structure editor',
    open: async (page) => {
      await openSqlite(page);
      await openTable(page, 'customers');
      await page.getByTestId('tableBrowser.header.more').click();
      await page.getByTestId('tableBrowser.toolbar.structure').click();
      await expect(page.getByTestId('structure.loaded')).toBeAttached();
    },
  },
  {
    name: 'export dialog',
    open: async (page) => {
      await openSqlite(page);
      await openTable(page, 'customers');
      await page.getByTestId('tableBrowser.header.more').click();
      await page.getByTestId('tableBrowser.toolbar.contribution.transfer.export').click();
      await expect(page.getByTestId('transfer.export.dialog')).toBeVisible();
    },
  },
  {
    name: 'jobs panel',
    open: async (page) => {
      await openSqlite(page);
      await openTable(page, 'customers');
      await page.getByTestId('tableBrowser.header.more').click();
      await page.getByTestId('tableBrowser.toolbar.contribution.transfer.export').click();
      await page.getByTestId('transfer.export.path').fill('/tmp/customers.csv');
      await page.getByTestId('transfer.export.start').click();
      await page.getByTestId('transfer.jobs.status').click();
      await expect(page.getByTestId('transfer.jobs.panel')).toBeVisible();
    },
  },
  {
    name: 'settings general',
    open: async (page) => {
      await runFromPalette(page, 'Open settings');
      await page.getByTestId('settings.sections.general').click();
      await expect(page.getByTestId('settings.view')).toBeVisible();
    },
  },
  {
    name: 'settings appearance',
    open: async (page) => {
      await runFromPalette(page, 'Open settings');
      await page.getByTestId('settings.sections.appearance').click();
      await expect(page.getByTestId('settings.section.appearance')).toBeVisible();
    },
  },
  {
    name: 'safety confirmation',
    open: openProductionConfirmation,
  },
  {
    name: 'project overview',
    scenario: 'projects',
    settings: { 'labs.projects': true },
    open: openProjectOverview,
  },
  {
    // WP 5.18 (plan §3.8): Settings → Agents with the bridge on, then the typed opt-in for a production connection.
    name: 'settings agents',
    scenario: 'projects',
    open: openAgents,
  },
  {
    name: 'agents opt-in',
    scenario: 'projects',
    open: async (page) => {
      await openAgents(page);
      await page.getByTestId(`mcp.connection.${PROD_EU}.read`).click();
      await expect(page.getByTestId('mcp.optIn.cancel')).toBeFocused();
    },
  },
  {
    // WP 5.20 (plan §3.9): Settings → Sync on the sync scenario, with its review list.
    name: 'settings sync',
    scenario: 'sync',
    open: async (page) => {
      await runFromPalette(page, 'Open settings');
      await page.getByTestId('settings.sections.sync').click();
      await expect(page.getByTestId('sync.review')).toBeVisible();
    },
  },
  {
    // WP 5.16 (plan §3.8): Settings → AI, then the typed opt-in for a protected connection.
    name: 'settings ai',
    scenario: 'ai',
    open: openAiSettings,
  },
  {
    name: 'ai opt-in',
    scenario: 'ai',
    open: async (page) => {
      await openAiSettings(page);
      await page.getByTestId('ai-settings.connection.0191f0a0-0000-7000-8000-000000000002.use').click();
      await expect(page.getByTestId('ai-settings.access.cancel')).toBeFocused();
    },
  },
  {
    // WP 5.17 (plan §3.7): the Ask box over a query tab, then what is sent.
    name: 'ai ask',
    scenario: 'ai',
    open: async (page) => {
      await openSqlite(page);
      await runFromPalette(page, 'New query tab');
      await page.locator('[data-testid="query.editor"] .cm-content').click();
      await page.keyboard.press('ControlOrMeta+L');
      await expect(page.getByTestId('aiAssistant.ask.prompt')).toBeFocused();
      await page.keyboard.type('customers with two orders');
    },
  },
  {
    name: 'ai context',
    scenario: 'ai',
    open: async (page) => {
      await openSqlite(page);
      await runFromPalette(page, 'New query tab');
      await page.locator('[data-testid="query.editor"] .cm-content').click();
      await page.keyboard.press('ControlOrMeta+L');
      await page.keyboard.type('customers with two orders');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('aiAssistant.context.dialog')).toBeVisible();
    },
  },
  {
    name: 'keymap',
    open: async (page) => {
      await runFromPalette(page, 'Open settings');
      await page.getByTestId('settings.sections.keymap').click();
      await expect(page.getByTestId('settings.keymap')).toBeVisible();
    },
  },
  {
    name: 'schema diff',
    open: async (page) => {
      await openSqlite(page);
      await runFromPalette(page, 'New schema comparison…');
      await expect(page.getByTestId('schemaDiff.tab')).toBeVisible();
      // By keyboard: a click would leave the Compare button hovered.
      await page.keyboard.press('ControlOrMeta+Enter');
      await expect(page.getByTestId('schemaDiff.tree')).toBeVisible();
      await expect(page.getByTestId('schemaDiff.script.text')).toBeVisible();
    },
  },
  {
    name: 'command palette',
    open: async (page) => {
      await openSqlite(page);
      await page.keyboard.press('ControlOrMeta+K');
      await expect(page.getByTestId('shell.palette.input')).toBeFocused();
    },
  },
];
