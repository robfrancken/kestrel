import { expect, test, type Page } from '@playwright/test';

import { leaveHome, type MockApp, openApp, runFromPalette, startMockApp } from './_harness';

// WP 2.3 acceptance criteria 8 and 11 in mock mode: organizing saved queries from the keyboard and by drag and drop,
// with light and dark screenshots. Creating one goes through savedQueries.saveDialog, which the query feature (WP
// 2.3a) calls; the component tests cover the dialog.

const LOCAL_SQLITE = '0191f0a0-0000-7000-8000-000000000004';

let app: MockApp;
test.beforeAll(async () => {
  app = await startMockApp();
});
test.afterAll(async () => {
  await app.close();
});

/** Restores a window with local.sqlite active, since no connections UI is merged yet. */
async function withActiveConnection(page: Page): Promise<void> {
  await page.evaluate((connectionId) => {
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
  await leaveHome(page);
  await expect(page.getByTestId('shell.workspace')).toBeVisible();
}

const REPORTS = '0191f0a0-0000-7000-8000-00000000c001';
const MONTHLY = '0191f0a0-0000-7000-8000-00000000c002';
const TOP = '0191f0a0-0000-7000-8000-00000000d001';
const ORDERS = '0191f0a0-0000-7000-8000-00000000d002';

test('organizes saved queries with the keyboard and drag and drop', async ({ page }, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await withActiveConnection(page);
  await page.emulateMedia({ colorScheme: 'light' });

  await runFromPalette(page, 'show saved queries');
  await expect(page.getByTestId('saved-queries.panel')).toBeVisible();
  await expect(page.getByTestId(`saved-queries.query.${ORDERS}`)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('saved-queries-light.png') });

  // A new folder, named from the keyboard.
  await page.getByTestId('saved-queries.newFolder').focus();
  await page.keyboard.press('Enter');
  await page.getByTestId('shell.dialog.input').fill('Adhoc');
  await page.getByTestId('shell.dialog.confirm').focus();
  await page.keyboard.press('Enter');
  const adhoc = page.getByRole('treeitem', { name: /Adhoc/ });
  await expect(adhoc).toBeVisible();

  // Move "Top customers" into Monthly with the move select.
  await page.getByTestId(`saved-queries.query.${TOP}.move`).focus();
  await page.keyboard.press('Enter');
  await page.getByTestId(`saved-queries.query.${TOP}.moveTo`).selectOption(MONTHLY);
  await expect(page.getByTestId(`saved-queries.query.${TOP}`)).toHaveAttribute('aria-level', '3');

  // Rename with F2 on the row.
  await page.getByTestId(`saved-queries.query.${TOP}`).focus();
  await page.keyboard.press('F2');
  await page.getByTestId('shell.dialog.input').fill('Best customers');
  await page.getByTestId('shell.dialog.confirm').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId(`saved-queries.query.${TOP}`)).toContainText('Best customers');

  // Drag "Orders this month" onto Reports.
  await page
    .getByTestId(`saved-queries.query.${ORDERS}`)
    .dragTo(page.getByTestId(`saved-queries.folder.${REPORTS}`));
  await expect(page.getByTestId(`saved-queries.query.${ORDERS}`)).toHaveAttribute('aria-level', '2');

  // Collapse a folder with the arrow keys; search.
  await page.getByTestId(`saved-queries.folder.${MONTHLY}`).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByTestId(`saved-queries.query.${TOP}`)).toBeHidden();
  await page.getByTestId('saved-queries.search').fill('orders');
  await expect(page.getByTestId(`saved-queries.query.${ORDERS}`)).toBeVisible();
  await expect(page.getByTestId(`saved-queries.query.${TOP}`)).toBeHidden();

  await runFromPalette(page, 'toggle theme');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.screenshot({ path: testInfo.outputPath('saved-queries-dark.png') });
  expect(errors).toEqual([]);
});
