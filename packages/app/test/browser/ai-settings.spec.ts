import { expect, type Page } from '@playwright/test';

import { type MockApp, openApp, runFromPalette, test } from './_harness';

// WP 5.16 PR 5 (plan §3.8; AI-1, AI-3, AI-4) on the mock: Settings → AI turns AI on only after the data policy, which
// says SQL, errors and plans can carry values; each preset fills its base URL; http to a remote host is refused with
// the reason; a local provider reads "Sent to localhost:11434"; the key field is never filled in; Test connection lists
// the models or the error; a protected connection needs its name typed; a connection that became protected shows
// Confirm again; the limits save. Light and dark screenshots go to test-results/. The axe screens are in
// a11y/screens.ts.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const PROD_EU = '0191f0a0-0000-7000-8000-000000000001';
const STAGING_SHOP = '0191f0a0-0000-7000-8000-000000000002';
const LOCAL_SQLITE = '0191f0a0-0000-7000-8000-000000000004';

async function openAiSettings(page: Page): Promise<void> {
  await runFromPalette(page, 'Open settings');
  await page.getByTestId('settings.sections.ai').click();
  await expect(page.getByTestId('ai-settings.section')).toBeVisible();
  await expect(page.getByTestId(`ai-settings.connection.${LOCAL_SQLITE}`)).toBeVisible();
}

test('turns AI on only after the data policy, which says SQL, errors and plans can carry values', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await page.emulateMedia({ colorScheme: 'light' });
  await openAiSettings(page);

  const enabled = page.getByTestId('ai-settings.enabled');
  await expect(enabled).toHaveAttribute('data-state', 'unchecked');
  await enabled.click();
  const dialog = page.getByTestId('ai-settings.policy.dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('SQL, errors and plans can still carry values');
  await expect(dialog).toContainText('Never rows is not never values.');
  await expect(page.getByTestId('ai-settings.policy.cancel')).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath('ai-policy-light.png'), fullPage: true });
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(enabled).toHaveAttribute('data-state', 'unchecked');

  await enabled.click();
  await page.getByTestId('ai-settings.policy.confirm').click();
  await expect(dialog).toBeHidden();
  await expect(enabled).toHaveAttribute('data-state', 'checked');
  // Off again needs no dialog.
  await enabled.click();
  await expect(enabled).toHaveAttribute('data-state', 'unchecked');
  await expect(dialog).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('lists where each provider sends, and blocks one without a model', async ({ page }, testInfo) => {
  await openApp(page, app, { scenario: 'ai' });
  await page.emulateMedia({ colorScheme: 'light' });
  await openAiSettings(page);
  const where = page.locator('[data-testid$=".where"]');
  await expect(where).toHaveText(['Sent to api.anthropic.com', 'Sent to localhost:11434']);
  await expect(page.getByText('Stays on this computer')).toHaveCount(0);
  await expect(page.locator('[data-testid$=".key"]')).toHaveText(['Key saved', 'No key']);

  await page.getByTestId('ai-settings.add.other').click();
  await page.getByTestId('ai-settings.provider.name').fill('Bare');
  await page.getByTestId('ai-settings.provider.baseUrl').fill('https://models.example.com/v1');
  await page.getByTestId('ai-settings.provider.save').click();
  await expect(page.getByTestId('ai-settings.provider.dialog')).toBeHidden();
  await expect(page.locator('[data-testid$=".blocker.noModel"]')).toHaveText(
    'No model: nothing is sent until you pick one.',
  );
  await page.screenshot({ path: testInfo.outputPath('ai-settings-light.png'), fullPage: true });
  await runFromPalette(page, 'toggle theme');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.screenshot({ path: testInfo.outputPath('ai-settings-dark.png'), fullPage: true });
});

test('fills each preset’s base URL, and refuses http to a remote host with the reason', async ({ page }) => {
  await openApp(page, app, { scenario: 'ai' });
  await openAiSettings(page);
  const presets = {
    anthropic: 'https://api.anthropic.com',
    openai: 'https://api.openai.com/v1',
    ollama: 'http://localhost:11434/v1',
    lmStudio: 'http://localhost:1234/v1',
    other: '',
  };
  for (const [preset, baseUrl] of Object.entries(presets)) {
    await page.getByTestId(`ai-settings.add.${preset}`).click();
    await expect(page.getByTestId('ai-settings.provider.baseUrl')).toHaveValue(baseUrl);
    await page.getByTestId('ai-settings.provider.cancel').click();
    await expect(page.getByTestId('ai-settings.provider.dialog')).toBeHidden();
  }

  await page.getByTestId('ai-settings.add.other').click();
  await page.getByTestId('ai-settings.provider.name').fill('LAN box');
  await page.getByTestId('ai-settings.provider.baseUrl').fill('http://models.example.com/v1');
  await page.getByTestId('ai-settings.provider.save').click();
  await expect(page.getByTestId('ai-settings.provider.error')).toContainText('https');
  await expect(page.getByTestId('ai-settings.provider.dialog')).toBeVisible();
});

test('never fills in the key field, says Key saved, and tests the provider', async ({ page }) => {
  await openApp(page, app, { scenario: 'ai' });
  await openAiSettings(page);
  await page.getByTestId('ai-settings.add.anthropic').click();
  const key = page.getByTestId('ai-settings.provider.key');
  await expect(key).toHaveAttribute('type', 'password');
  await expect(key).toHaveValue('');

  // No key yet: Anthropic refuses, and the dialog says so.
  await page.getByTestId('ai-settings.provider.test').click();
  await expect(page.getByTestId('ai-settings.provider.test.error')).toContainText('refused the key');

  await key.fill('sk-ant-canary-0123456789');
  await page.getByTestId('ai-settings.provider.test').click();
  await expect(page.getByTestId('ai-settings.provider.test.models')).toHaveText('Found 2 models.');
  await expect(page.getByTestId('ai-settings.provider.model')).toHaveValue('claude-sonnet-4-5');
  await expect(page.locator('datalist option')).toHaveCount(2);
  await expect(page.getByTestId('ai-settings.provider.key.saved')).toBeVisible();
  await expect(key).toHaveCount(0);
  await page.getByTestId('ai-settings.provider.save').click();
  await expect(page.getByTestId('ai-settings.provider.dialog')).toBeHidden();
  expect(await page.content()).not.toContain('sk-ant-canary-0123456789');

  // The new provider is the last row: its dialog offers Replace, with an empty field.
  await page.locator('[data-testid$=".edit"]').last().click();
  await page.getByTestId('ai-settings.provider.key.replace').click();
  await expect(page.getByTestId('ai-settings.provider.key')).toHaveValue('');
});

test('asks for a protected connection’s name from the keyboard, and confirms one that became protected', async ({
  page,
}) => {
  await openApp(page, app, { scenario: 'ai' });
  await openAiSettings(page);

  await page.getByTestId(`ai-settings.connection.${STAGING_SHOP}.use`).focus();
  await page.keyboard.press('Space');
  const dialog = page.getByTestId('ai-settings.access.dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('ai-settings.access.rows')).toHaveText(
    'Rows from a protected connection are never sent.',
  );
  await expect(page.getByTestId('ai-settings.access.values')).toContainText(
    'SQL, errors and plans can still carry',
  );
  await expect(page.getByTestId('ai-settings.access.cancel')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByTestId('ai-settings.access.typedName')).toBeFocused();
  await page.keyboard.type('staging-sho');
  await expect(page.getByTestId('ai-settings.access.confirm')).toBeDisabled();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await page.keyboard.type('p');
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId(`ai-settings.connection.${STAGING_SHOP}.use`)).toHaveAttribute(
    'data-state',
    'checked',
  );

  await expect(page.getByTestId(`ai-settings.connection.${PROD_EU}.use`)).toHaveCount(0);
  await page.getByTestId(`ai-settings.connection.${PROD_EU}.confirmAgain`).click();
  await expect(page.getByTestId('ai-settings.access.again')).toContainText('prod-eu');
  await page.getByTestId('ai-settings.access.typedName').fill('prod-eu');
  await page.getByTestId('ai-settings.access.confirm').click();
  await expect(page.getByTestId(`ai-settings.connection.${PROD_EU}.use`)).toHaveAttribute(
    'data-state',
    'checked',
  );
});

test('saves the limits', async ({ page }) => {
  await openApp(page, app, { scenario: 'ai' });
  await openAiSettings(page);
  const context = page.getByTestId('ai-settings.limits.maxContextTokens');
  await expect(context).toHaveValue('8000');
  await context.fill('12000');
  await context.press('Enter');
  await expect(page.getByTestId('ai-settings.limits.maxContextTokens.error')).toHaveCount(0);
  const output = page.getByTestId('ai-settings.limits.maxOutputTokens');
  await output.fill('10');
  await output.press('Enter');
  await expect(page.getByTestId('ai-settings.limits.maxOutputTokens.error')).toBeVisible();
  // Read back after a reload of the section: the setting kept the valid value.
  await page.getByTestId('settings.sections.mcp').click();
  await page.getByTestId('settings.sections.ai').click();
  await expect(page.getByTestId('ai-settings.limits.maxContextTokens')).toHaveValue('12000');
});
