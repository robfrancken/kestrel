import { expect, test, type Page } from '@playwright/test';

import { leaveHome, type MockApp, openApp, runFromPalette, startMockApp } from './_harness';

// WP 2.3 acceptance criteria 9 and 11 in mock mode: the console panel's shortcut, filters and empty state from the
// keyboard, with light and dark screenshots. Nothing in the browser build sends statements yet (the query feature is
// WP 2.3a), so the entries, filtering and the 5,000 cap are covered by the component tests.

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

test('toggles the console log and its filters from the keyboard', async ({ page }, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await withActiveConnection(page);
  await page.emulateMedia({ colorScheme: 'light' });

  await page.keyboard.press('ControlOrMeta+Shift+L');
  await expect(page.getByTestId('console-log.panel')).toBeVisible();
  await expect(page.getByTestId('console-log.empty')).toBeVisible();

  await page.getByTestId('console-log.filter.origin').focus();
  await page.getByTestId('console-log.filter.origin').selectOption('editor');
  await page.getByTestId('console-log.filter.status').selectOption('error');
  await expect(page.getByTestId('console-log.filter.status')).toHaveValue('error');
  await page.screenshot({ path: testInfo.outputPath('console-log-light.png') });

  await runFromPalette(page, 'toggle theme');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.screenshot({ path: testInfo.outputPath('console-log-dark.png') });

  await page.locator('body').click();
  await page.keyboard.press('ControlOrMeta+Shift+L');
  await expect(page.getByTestId('console-log.panel')).toBeHidden();
  expect(errors).toEqual([]);
});
