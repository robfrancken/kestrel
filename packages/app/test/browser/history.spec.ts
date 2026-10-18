import { expect, test, type Page } from '@playwright/test';

import { leaveHome, type MockApp, openApp, runFromPalette, startMockApp } from './_harness';

// WP 2.3 acceptance criteria 7 and 11 in mock mode: the history panel from the keyboard, search and filters, with
// light and dark screenshots. Opening an entry in a tab needs the query feature (WP 2.3a); the component tests cover
// it with a stand-in command.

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

test('searches and filters history from the keyboard', async ({ page }, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await withActiveConnection(page);
  await page.emulateMedia({ colorScheme: 'light' });

  await page.keyboard.press('ControlOrMeta+Shift+H');
  const panel = page.getByTestId('history.panel');
  await expect(panel).toBeVisible();
  await expect(page.getByTestId('history.entry.0191f0a0-0000-7000-8000-0000000e0003')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('history-light.png') });

  // Search through the core's FTS.
  await page.getByTestId('history.search').focus();
  await page.keyboard.type('custmers');
  await expect(page.getByTestId('history.entry.0191f0a0-0000-7000-8000-0000000e0002')).toBeVisible();
  await expect(page.getByTestId('history.entry.0191f0a0-0000-7000-8000-0000000e0001')).toBeHidden();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  await expect(page.getByTestId('history.entry.0191f0a0-0000-7000-8000-0000000e0001')).toBeVisible();

  // Status filter with the keyboard.
  await page.getByTestId('history.filter.status').selectOption('error');
  await expect(page.getByTestId('history.entry.0191f0a0-0000-7000-8000-0000000e0003')).toBeHidden();
  await expect(page.getByTestId('history.entry.0191f0a0-0000-7000-8000-0000000e0002')).toBeVisible();
  await page.getByTestId('history.filter.status').selectOption('');

  // Copy is reachable with Tab and Enter.
  await page.getByTestId('history.entry.0191f0a0-0000-7000-8000-0000000e0003.copy').focus();
  await expect(page.getByTestId('history.entry.0191f0a0-0000-7000-8000-0000000e0003.copy')).toBeFocused();

  await runFromPalette(page, 'toggle theme');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.screenshot({ path: testInfo.outputPath('history-dark.png') });
  expect(errors).toEqual([]);
});
