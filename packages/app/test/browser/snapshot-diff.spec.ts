import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { leaveHome, test, type MockApp } from './_harness';

// Capture and snapshot design §14 and §16.4 (WP 13.19b, workflow 7) in a real browser on the mock core: the hand-off
// database.openSnapshotDiff opens a step diff read-only, each changed table with its inserted, updated and deleted
// rows by key, a keyless table's count, and secret columns as [redacted]. Until review's finding (14.14b) and sites'
// snapshot list (13.19d) land, the test runs the hand-off through the shell, as they will.

test.describe.configure({ timeout: 90_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const LOCAL_SQLITE = '0191f0a0-0000-7000-8000-000000000004';
const MOCK_DIFF_ID = '0192f3a4-7b2c-4d4e-9f90-00000000d1ff';

type TestWindow = Window & {
  __snapshotDiffTest: { shell: { commands: { execute(id: string, args?: unknown): Promise<unknown> } } };
};

/** The app on the default scenario, with its shell on window.__snapshotDiffTest. */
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
          window.__snapshotDiffTest = await mountApp('#app');
        </script>`,
      );
      await route.fulfill({ response, body: html });
    },
  );
  await page.goto(`${app.url}?scenario=default`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByTestId('shell.root')).toBeVisible();
  await leaveHome(page);
  await page.waitForFunction(() => '__snapshotDiffTest' in window);
}

test('shows a step diff read-only, by table and key, with secret columns redacted', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openTestApp(page, errors);
  await page.evaluate(
    ({ connectionId, diffId }) =>
      (window as unknown as TestWindow).__snapshotDiffTest.shell.commands.execute(
        'database.openSnapshotDiff',
        {
          targetId: connectionId,
          payload: { diffId },
        },
      ),
    { connectionId: LOCAL_SQLITE, diffId: MOCK_DIFF_ID },
  );

  const tab = page.getByTestId('snapshotDiff.tab');
  await expect(tab).toBeVisible();
  await expect(page.getByTestId('snapshotDiff.summary')).toHaveText('4 tables changed');
  await expect(page.getByTestId('snapshotDiff.table')).toHaveCount(4);
  const orders = page.locator('[data-testid="snapshotDiff.table"][data-table="orders"]');
  await expect(orders.getByTestId('snapshotDiff.update')).toContainText('refund_pending');
  const users = page.locator('[data-testid="snapshotDiff.table"][data-table="users"]');
  await expect(users.locator('[data-cell="redacted"]').first()).toHaveText('[redacted]');
  await expect(page.getByTestId('snapshotDiff.keyless')).toHaveText(/2 rows added or removed/);
  await expect(tab.getByRole('button')).toHaveCount(0);

  const results = await new AxeBuilder({ page }).include('[data-testid="snapshotDiff.tab"]').analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('snapshot-diff.png') });
  expect(errors).toEqual([]);
});
