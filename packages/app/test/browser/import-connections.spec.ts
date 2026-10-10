import { expect, test, type Page } from '@playwright/test';

import { openApp, runFromPalette, startMockApp, type MockApp } from './_harness';

// WP 2.8 acceptance criteria 4 and 6: the import wizard end to end in mock mode, keyboard only, with screenshots.

let app: MockApp;
test.beforeAll(async () => {
  app = await startMockApp();
});
test.afterAll(async () => {
  await app.close();
});

/** Presses Tab until the element is focused, proving it can be reached from the keyboard. */
async function tabTo(page: Page, testId: string): Promise<void> {
  const target = page.getByTestId(testId);
  for (let i = 0; i < 40; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`Could not reach ${testId} with Tab`);
}

test('imports TablePlus connections with the keyboard alone', async ({ page }, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await expect(page.getByTestId('shell.welcome')).toBeVisible();

  await runFromPalette(page, 'import connections from other apps');
  await expect(page.getByTestId('import-connections.wizard')).toBeVisible();
  await expect(page.getByTestId('import-connections.source.tableplus')).toContainText('3 connections');
  await page.screenshot({ path: testInfo.outputPath('import-1-sources.png') });

  await tabTo(page, 'import-connections.source.tableplus');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('import-connections.candidate.tp-1')).toBeVisible();
  await expect(page.getByTestId('import-connections.candidate.tp-3.check')).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath('import-2-candidates.png') });

  await tabTo(page, 'import-connections.candidate.tp-2.check');
  await page.keyboard.press('Space');
  await expect(page.getByTestId('import-connections.candidate.tp-2.check')).toHaveAttribute(
    'data-state',
    'unchecked',
  );
  await tabTo(page, 'import-connections.next');
  await page.keyboard.press('Enter');

  await expect(page.getByTestId('import-connections.passwords')).toContainText('keychain');
  await page.screenshot({ path: testInfo.outputPath('import-3-passwords.png') });
  await tabTo(page, 'import-connections.next');
  await page.keyboard.press('Enter');

  await expect(page.getByTestId('import-connections.group')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('import-4-group.png') });
  await tabTo(page, 'import-connections.import');
  await page.keyboard.press('Enter');

  const summary = page.getByTestId('import-connections.summary');
  await expect(summary).toContainText('Imported 1 connection');
  await expect(page.getByTestId('import-connections.summary.needPassword')).toContainText('Analytics');
  await page.screenshot({ path: testInfo.outputPath('import-5-summary.png') });
  await tabTo(page, 'import-connections.done');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('import-connections.wizard')).toBeHidden();

  // Escape cancels a fresh wizard.
  await runFromPalette(page, 'import connections from other apps');
  await expect(page.getByTestId('import-connections.wizard')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('import-connections.wizard')).toBeHidden();
  expect(errors).toEqual([]);
});
