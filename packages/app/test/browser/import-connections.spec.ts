import { expect, type Page } from '@playwright/test';

import { openApp, runFromPalette, test, type MockApp } from './_harness';

// WP 2.8 acceptance criteria 4 and 6: the import wizard end to end in mock mode, keyboard only, with screenshots.

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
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

  await expect(page.getByTestId('import-connections.passwords')).toContainText(
    "keeps passwords in your system's secret storage",
  );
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

// ROB-130: an app kept where the system asks first is imported from a file the user chooses, and an app found but
// unreadable says why. The first run lists the apps; once there are connections, the start page's ··· menu opens the
// wizard, which lists them (UI-4a).
test('the first run imports from Sequel Ace through a chosen file, and the wizard says why Beekeeper Studio is unavailable', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { scenario: 'empty', errors });
  const chooseFile = page.getByTestId('connections.import.app.sequelAce.chooseFile');
  await expect(chooseFile).toHaveText('Import from Sequel Ace…');
  // The panel shows all its rows: squeezed by the page, it clipped them and their buttons took no clicks.
  const panel = page.getByTestId('connections.import');
  expect(await panel.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
  await chooseFile.click();
  // In the browser the import dialog is a path prompt; the wizard behind it says where the file usually is.
  await expect(page.getByTestId('import-connections.source.sequelAce.hint')).toContainText(
    'com.sequel-ace.sequel-ace',
  );
  await page.getByTestId('shell.dialog.input').fill('/Users/ada/Favorites.plist');
  await page.screenshot({ path: testInfo.outputPath('import-choose-file.png') });
  await page.getByTestId('shell.dialog.confirm').click();
  await expect(page.getByTestId('import-connections.candidate.sa-1')).toBeVisible();
  await page.getByTestId('import-connections.cancel').click();
  expect(errors).toEqual([]);

  await openApp(page, app, { scenario: 'errors' });
  await page.getByTestId('connections.welcome.header.more').click();
  await page.getByTestId('connections.welcome.importExternal').click();
  await expect(page.getByTestId('import-connections.sources')).toContainText(
    "app.db didn't answer within 5 seconds",
  );
  await page.screenshot({ path: testInfo.outputPath('import-unavailable.png') });
});
