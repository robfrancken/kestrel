import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { leaveHome, test, type MockApp } from './_harness';

// Deploy Phase 2 plan PR 6 (DEPLOY-16, workflow 8) in a real browser on the mock core: the deploy applet's hand-off
// database.openSqlReview opens a read-only review of a plan's migration SQL, flagged statements marked, with no Run.
// Open as a query opens an unsaved query tab with the SQL that runs nothing. Until the deploy plan's "Open in" button
// lands (PR 7), the test runs the hand-off through the shell, as the button will.

test.describe.configure({ timeout: 90_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000b001';
const LOCAL_SQLITE = '0191f0a0-0000-7000-8000-000000000004';
const SQL =
  'create table orders (id integer)' + ';\n' + 'drop table legacy_carts' + ';\n' + 'delete from sessions';

type TestWindow = Window & {
  __sqlReviewTest: { shell: { commands: { execute(id: string, args?: unknown): Promise<unknown> } } };
};

/** The app on the `projects` scenario, with its shell on window.__sqlReviewTest. */
async function openTestApp(page: Page, errors: string[]): Promise<void> {
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    // The dev server's HMR socket can't connect to a document served through page.route; that's not the app.
    if (message.type() === 'error' && !/WebSocket connection to|\[vite\]/.test(message.text()))
      errors.push(message.text());
  });
  await page.route(
    (url) => url.pathname === '/' || url.pathname === '/index.html',
    async (route) => {
      const response = await route.fetch();
      const html = (await response.text()).replace(
        /<script type="module" src="[^"]*main\.ts"><\/script>/,
        `<script type="module">
          import '/src/styles.css';
          import { mountApp } from '/src/index.ts';
          window.__sqlReviewTest = await mountApp('#app');
        </script>`,
      );
      await route.fulfill({ response, body: html });
    },
  );
  await page.goto(`${app.url}?scenario=projects`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByTestId('shell.root')).toBeVisible();
  await leaveHome(page);
  await page.waitForFunction(() => '__sqlReviewTest' in window);
}

/** What the deploy plan's "Open in" button hands over: shop's local environment and its linked connection. */
async function handOver(page: Page): Promise<void> {
  await page.evaluate(
    ({ projectId, connectionId, sql }) =>
      (window as unknown as TestWindow).__sqlReviewTest.shell.commands.execute('database.openSqlReview', {
        projectId,
        environmentKey: 'local',
        targetId: connectionId,
        payload: {
          sql,
          flags: [
            { statement: 1, reason: 'drop' },
            { statement: 2, reason: 'deleteAll' },
            { statement: 5, reason: 'truncate' },
          ],
        },
      }),
    { projectId: SHOP, connectionId: LOCAL_SQLITE, sql: SQL },
  );
}

test('reviews deploy SQL read-only, then opens it as a query that runs nothing', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openTestApp(page, errors);
  await handOver(page);

  const tab = page.getByTestId('sqlReview.tab');
  await expect(tab).toBeVisible();
  await expect(page.getByTestId('sqlReview.banner')).toContainText('This SQL runs on deploy, not here');
  await expect(page.getByTestId('sqlReview.statement')).toHaveCount(3);
  // The flag past the last statement is left out.
  await expect(page.getByTestId('sqlReview.flag')).toHaveText(['Drops an object', 'Deletes every row']);
  await expect(tab.getByRole('button', { name: /run/i })).toHaveCount(0);

  const results = await new AxeBuilder({ page }).include('[data-testid="sqlReview.tab"]').analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('sql-review.png') });

  await page.getByTestId('sqlReview.openAsQuery').click();
  const editor = page.locator('[data-testid="query.editor"] .cm-content');
  await expect(editor).toContainText('drop table legacy_carts');
  await expect(page.getByTestId('query.results.summary')).toHaveCount(0);
  expect(errors).toEqual([]);
});
