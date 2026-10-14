import { expect, test } from '@playwright/test';

import {
  expectArrowKeysKeepHighlightInView,
  openApp,
  openPalette,
  runFromPalette,
  startMockApp,
  type MockApp,
} from './_harness';

// WP 0.4 acceptance criterion 11: mock mode loads, the palette opens and runs a command, and the theme switches.
// Light and dark screenshots go to test-results/, which CI uploads.

let app: MockApp;
test.beforeAll(async () => {
  app = await startMockApp();
});
test.afterAll(async () => {
  await app.close();
});

test('loads mock mode, runs commands from the palette, and switches theme', async ({ page }, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.getByTestId('shell.welcome')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('shell-light.png') });

  await openPalette(page);
  await expect(page.getByTestId('shell.palette.item.app.toggleTheme')).toBeVisible();
  await page.keyboard.press('Escape');

  await runFromPalette(page, 'toggle theme');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.screenshot({ path: testInfo.outputPath('shell-dark.png') });

  // The setting persists through the mock's localStorage.
  await page.reload();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await runFromPalette(page, 'toggle theme');
  await expect(page.locator('html')).not.toHaveClass(/dark/);
  expect(errors).toEqual([]);
});

test('keeps the highlighted command in view while the arrow keys move it, wrapping both ways', async ({
  page,
}) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  const list = page.getByTestId('shell.palette.list');
  await expectArrowKeysKeepHighlightInView(page, list, async () => {
    await openPalette(page);
    await expect(list.getByRole('option').first()).toBeVisible();
  });
  expect(errors).toEqual([]);
});

test('renders the ui-kit gallery at #/dev/ui', async ({ page }) => {
  await page.goto(`${app.url}#/dev/ui`);
  await expect(page.getByTestId('dev.gallery')).toBeVisible();
  await expect(page.getByTestId('gallery.ready')).toBeVisible();
});
