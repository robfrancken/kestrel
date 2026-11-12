import { expect, type Page } from '@playwright/test';

import { type MockApp, openApp, test } from './_harness';

// WP 5.1 PR 4, keyboard only: an external driver that can be connected is an engine like any other; one that can't is
// shown disabled, with its reason and the core's message.

// The first page load waits for Vite to optimise dependencies.
test.describe.configure({ timeout: 180_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

async function press(page: Page, testId: string, key = 'Enter'): Promise<void> {
  await page.getByTestId(testId).focus();
  await page.keyboard.press(key);
}

async function typeInto(page: Page, testId: string, text: string): Promise<void> {
  await page.getByTestId(testId).focus();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(text);
}

test('offers csv, shows legacy-x unavailable with its reason, and tests and saves a csv connection', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { scenario: 'externalDrivers', errors });
  await press(page, 'connections.welcome.new');
  await expect(page.getByTestId('connections.form.body')).toBeVisible();
  // Past the four common engines (UI-4a).
  await press(page, 'connections.form.engine.more');

  await expect(page.getByTestId('connections.form.engine.csv')).toBeEnabled();
  await expect(page.getByTestId('connections.form.engine.legacy-x')).toBeDisabled();
  const reason = page.getByTestId('connections.form.engine.legacy-x.unavailable');
  await expect(reason).toContainText('Speaks an unsupported protocol');
  await expect(page.getByTestId('connections.form.engine.csv.unavailable')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('external-drivers-picker.png') });

  await press(page, 'connections.form.engine.csv');
  await expect(page.getByTestId('connections.form.engine.csv')).toHaveAttribute('aria-checked', 'true');
  await typeInto(page, 'connections.form.name', 'orders-csv');
  await typeInto(page, 'connections.form.field.file', '/data/orders');

  await press(page, 'connections.form.test');
  await expect(page.getByTestId('connections.test.result')).toContainText('Connected');

  await press(page, 'connections.form.save');
  await expect(page.getByTestId('connections.form')).toBeHidden();
  await expect(
    page.locator('[data-testid^="connections.tree.row."]').filter({ hasText: 'orders-csv' }).first(),
  ).toBeVisible();
  expect(errors).toEqual([]);
});
