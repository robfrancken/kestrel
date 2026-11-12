import {
  clickInGrid,
  focusEditorAt,
  framed,
  hideSidebar,
  LOCAL_SQLITE,
  newQuery,
  openLocal,
  openProdEu,
  PROD_EU,
  settle,
  startCommand,
  type Scene,
} from './harness.ts';

// The database applet's tools beside the grid and the editor (database/query-plans.md, database/charts.md,
// database/query-parameters.md, database/snippets.md, database/er-diagrams.md, database/schema-diff.md,
// database/server-activity.md and database/users.md), on the default scenario. prod-eu is PostgreSQL, so it has
// every one of them; the mock plans every statement as the same three-level plan, compares any two schemas as the same
// fixed difference, and charts the rows `SELECT <columns> FROM <table>` gives.

/** A taller window, for a query tab whose results share it with the editor. */
const TALL = { width: 1280, height: 960 };

/** Snippets for the Snippets panel: one for local.sqlite alone, three for every connection. */
const SNIPPETS = [
  {
    id: 'recent-orders',
    name: 'Recent orders',
    prefix: 'recent',
    description: "A customer's latest orders",
    body: 'SELECT id, total, ordered_at\nFROM orders\nWHERE customer_id = ${1:customer_id}\nORDER BY ordered_at DESC\nLIMIT ${2:20};',
    connectionId: LOCAL_SQLITE,
  },
  {
    id: 'select-all',
    name: 'Select all',
    prefix: 'selall',
    description: 'Every column of a table, limited',
    body: 'SELECT * FROM ${1:table} LIMIT ${2:100};',
    connectionId: null,
  },
  {
    id: 'count-rows',
    name: 'Count rows',
    prefix: 'count',
    description: 'How many rows match',
    body: 'SELECT count(*) FROM ${1:table} WHERE ${2:condition};',
    connectionId: null,
  },
  {
    id: 'update-by-id',
    name: 'Update by id',
    prefix: 'upd',
    description: 'One row, by its key',
    body: 'UPDATE ${1:table}\nSET ${2:column} = ${3:value}\nWHERE id = ${4:id};',
    connectionId: null,
  },
];

export const SCENES: Scene[] = [
  // database/query-plans.md: the plan of a join, its full scan marked and selected.
  {
    name: 'query-plan',
    lightOnly: true,
    async run(page) {
      await page.setViewportSize(TALL);
      await openProdEu(page);
      await hideSidebar(page);
      await newQuery(
        page,
        "SELECT o.id, o.total, c.full_name\nFROM orders o\nJOIN customers c ON c.id = o.customer_id\nWHERE o.status = 'paid'\nORDER BY o.ordered_at DESC;\n",
      );
      await focusEditorAt(page, 'start');
      startCommand(page, 'query.explainVisual');
      await page.getByTestId('query.plan.highlight.n3.seqScanLarge').waitFor();
      await clickInGrid(page.getByTestId('query.plan.row.n3'));
      await page.getByTestId('query.plan.details').waitFor();
      await settle(page);
    },
  },

  // database/charts.md: order totals by status, as the bar chart the result suggests.
  {
    name: 'chart',
    lightOnly: true,
    async run(page) {
      await page.setViewportSize(TALL);
      await openLocal(page);
      await hideSidebar(page);
      await newQuery(page, 'SELECT status, total FROM orders;\n');
      await focusEditorAt(page, 'start');
      await page.keyboard.press('ControlOrMeta+Enter');
      await page.getByTestId('grid.cell').first().waitFor();
      await page.locator('[data-testid$=".action.charts.show"]').first().click();
      await page.locator('[data-testid="charts.view"][data-status="ready"]').waitFor();
      await page.locator('[data-testid="charts.plot"][data-type="bar"]').waitFor();
      await settle(page);
    },
  },

  // database/query-parameters.md: two named parameters, filled in.
  framed(['query.params.dialog'], {
    name: 'query-parameters',
    lightOnly: true,
    async run(page) {
      await openLocal(page);
      await newQuery(page, 'SELECT *\nFROM orders\nWHERE status = :status\n  AND total >= :min_total;\n');
      await focusEditorAt(page, 'start');
      await page.keyboard.press('ControlOrMeta+Enter');
      await page.getByTestId('query.params.dialog').waitFor();
      await page.getByTestId('query.params.value.status').fill('paid');
      await page.getByTestId('query.params.value.min_total').fill('500');
      await page.getByTestId('query.params.type.min_total').selectOption('number');
      await settle(page);
    },
  }),

  // database/snippets.md: the Snippets panel beside a query tab.
  {
    name: 'snippets',
    lightOnly: true,
    settings: { 'snippets.library': SNIPPETS },
    async run(page) {
      await openLocal(page);
      await hideSidebar(page);
      await newQuery(page, 'SELECT id, total, ordered_at\nFROM orders\nWHERE customer_id = 42\nLIMIT 20;\n');
      startCommand(page, 'snippets.show');
      await page.getByTestId('snippets.item.recent-orders').waitFor();
      await page.getByTestId('snippets.item.update-by-id').waitFor();
      await settle(page);
    },
  },

  // database/er-diagrams.md: orders and the tables one key away, orders selected.
  {
    name: 'er-diagram',
    lightOnly: true,
    async run(page) {
      await openProdEu(page);
      await hideSidebar(page);
      startCommand(page, 'erDiagram.open', {
        ref: { connectionId: PROD_EU, database: 'shop', schema: 'public', name: 'orders', kind: 'table' },
      });
      await page.locator('[data-testid="erDiagram.root"][data-status="ready"]').waitFor();
      startCommand(page, 'erDiagram.fit');
      await page.waitForTimeout(500); // the fit animates the view
      await clickInGrid(page.getByTestId('erDiagram.node.orders'));
      await page.getByTestId('erDiagram.root').getByText('Referenced by').first().waitFor();
      await settle(page);
    },
  },

  // database/schema-diff.md: prod-eu's analytics schema compared with public, its differences and script.
  {
    name: 'schema-diff',
    lightOnly: true,
    async run(page) {
      await openProdEu(page);
      await hideSidebar(page);
      startCommand(page, 'schemaDiff.open', {
        source: { connectionId: PROD_EU, database: 'shop', schema: 'analytics' },
        target: { connectionId: PROD_EU, database: 'shop', schema: 'public' },
      });
      await page.getByTestId('schemaDiff.compare').click();
      await page.getByTestId('schemaDiff.script.text').waitFor();
      await settle(page);
    },
  },

  // database/server-activity.md: prod-eu's sessions, the one holding a lock selected.
  {
    name: 'server-activity',
    lightOnly: true,
    async run(page) {
      await openProdEu(page);
      await hideSidebar(page);
      startCommand(page, 'serverActivity.open');
      const row = (id: number) =>
        page.locator(`[data-testid="serverActivity.sessions.row"][data-process-id="${id}"]`);
      await row(4102).waitFor();
      await clickInGrid(row(4101));
      await page.getByTestId('serverActivity.detail.query').waitFor();
      await settle(page);
    },
  },

  // database/users.md: shop_app's privileges, with SELECT on everything in public staged.
  {
    name: 'users',
    lightOnly: true,
    async run(page) {
      await openProdEu(page);
      await hideSidebar(page);
      startCommand(page, 'users.open');
      const account = page.locator(
        `[data-testid="users.list.row"][data-principal='${JSON.stringify(['shop_app', null])}']`,
      );
      await account.click();
      await page.getByTestId('users.detail.privileges').click();
      await page.getByTestId('users.matrix.cell').first().waitFor();
      await page
        .getByRole('row')
        .filter({
          has: page.getByTestId('users.matrix.rowHeader').filter({ hasText: /^Everything in public$/ }),
        })
        .locator('[data-privilege="SELECT"]')
        .click();
      await page.getByTestId('users.changes.row').first().waitFor();
      await settle(page);
    },
  },
];
