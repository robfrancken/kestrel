import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { openApp, runFromPalette, test, type MockApp } from './_harness';

// WP 14.5 (review design §4.1, §5.2 "Browser"): sign in to GitHub on the mock's `review-empty` scenario with the
// device code and with a token, then sign out from Settings → Accounts. The mock approves a device flow 2 s after it
// starts and refuses a token that starts with `bad`. Axe on the dialog and the section, and screenshots in Graphite
// and Graphite Light to test-results/ for the pull request.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const serious = async (page: Page): Promise<string[]> => {
  const results = await new AxeBuilder({ page }).analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

async function openAccounts(page: Page): Promise<void> {
  await runFromPalette(page, 'Manage accounts');
  await expect(page.getByTestId('accounts.section')).toBeVisible();
}

test('signs in with the device code: the code to copy, GitHub to open, then signed in', async ({ page }) => {
  await openApp(page, app, { scenario: 'review-empty' });
  await runFromPalette(page, 'Sign in to GitHub');
  const dialog = page.getByTestId('accounts.signIn.dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('accounts.signIn.hostKind.github')).toHaveAttribute('data-state', 'checked');
  await expect(page.getByTestId('accounts.signIn.memoryOnly')).toHaveAttribute('data-state', 'unchecked');
  expect(await serious(page)).toEqual([]);
  await page.getByTestId('accounts.signIn.start').click();
  await expect(page.getByTestId('accounts.signIn.code')).toHaveText('WDJB-MJHT');
  await expect(page.getByTestId('accounts.signIn.code')).toHaveCSS('font-size', '20px');
  await expect(page.getByTestId('accounts.signIn.copy')).toBeVisible();
  await expect(page.getByTestId('accounts.signIn.open')).toBeVisible();
  await expect(page.getByTestId('accounts.signIn.waiting')).toContainText('Waiting for you to approve');
  expect(await serious(page)).toEqual([]);
  await expect(page.getByTestId('accounts.signIn.done')).toHaveText('Signed in to github.com as @ana.', {
    timeout: 10_000,
  });
  await page.getByTestId('accounts.signIn.close').click();
  await expect(dialog).toBeHidden();
  await openAccounts(page);
  await expect(page.locator('[data-testid^="accounts.list.item."]')).toHaveCount(1);
  await expect(page.locator('[data-testid^="accounts.list.item."]')).toContainText('Signed in with a code');
});

test('Enterprise asks for a host and its App’s client ID, and says when the sign-in is declined', async ({
  page,
}) => {
  await openApp(page, app, { scenario: 'review-empty' });
  await runFromPalette(page, 'Sign in to GitHub');
  await page.getByTestId('accounts.signIn.hostKind.enterprise').click();
  await page.getByTestId('accounts.signIn.host').fill('10.0.0.1');
  await page.getByTestId('accounts.signIn.start').click();
  await expect(page.getByTestId('accounts.signIn.hostError')).toBeVisible();
  await expect(page.getByTestId('accounts.signIn.clientIdError')).toBeVisible();
  await page.getByTestId('accounts.signIn.host').fill('https://github.acme.internal/');
  await page.getByTestId('accounts.signIn.clientId').fill('Iv1.denied');
  await page.getByTestId('accounts.signIn.start').click();
  await expect(page.getByTestId('accounts.signIn.code')).toBeVisible();
  await expect(page.getByTestId('accounts.signIn.denied')).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('accounts.signIn.retry').click();
  await expect(page.getByTestId('accounts.signIn.host')).toHaveValue('https://github.acme.internal/');
});

test('signs in with a token, shows GitHub’s refusal, then signs out from Settings → Accounts', async ({
  page,
}) => {
  await openApp(page, app, { scenario: 'review-empty' });
  await openAccounts(page);
  await expect(page.getByTestId('accounts.list.empty')).toBeVisible();
  await page.getByTestId('accounts.list.signIn').click();
  await expect(page.getByTestId('accounts.signIn.dialog')).toBeVisible();
  await page.getByTestId('accounts.signIn.token').click();
  await expect(page.getByTestId('accounts.signIn.tokenInput')).toHaveAttribute('type', 'password');
  await expect(page.getByTestId('accounts.signIn.tokenScopes')).toContainText('repo scope');
  expect(await serious(page)).toEqual([]);
  await page.getByTestId('accounts.signIn.tokenInput').fill('bad-token');
  await page.getByTestId('accounts.signIn.tokenSubmit').click();
  // #964 (hunt 6, design call 18): GitHub's refusal reads in the dialog's own words, with the code in small type.
  await expect(page.getByTestId('accounts.signIn.tokenRejected')).toContainText(
    'GitHub didn’t accept this token. Check it hasn’t expired or been revoked.',
  );
  await expect(page.getByTestId('accounts.signIn.tokenRejected.code')).toHaveText('AUTH_FAILED');
  await page.getByTestId('accounts.signIn.tokenInput').fill('ghp_example');
  await page.getByTestId('accounts.signIn.tokenSubmit').click();
  await expect(page.getByTestId('accounts.signIn.done')).toHaveText('Signed in to github.com as @ana.');
  await page.getByTestId('accounts.signIn.close').click();

  const item = page.locator('[data-testid^="accounts.list.item."]');
  await expect(item).toHaveCount(1);
  await expect(item).toContainText('Personal access token');
  const id = ((await item.getAttribute('data-testid')) ?? '').replace('accounts.list.item.', '');
  await page.getByTestId(`accounts.list.more.${id}`).click();
  await page.getByTestId(`accounts.list.test.${id}`).click();
  await expect(page.getByTestId(`accounts.list.testOk.${id}`)).toContainText('requests left');
  expect(await serious(page)).toEqual([]);

  await page.getByTestId(`accounts.list.more.${id}`).click();
  await page.getByTestId(`accounts.list.signOut.${id}`).click();
  await expect(page.getByTestId('shell.dialog')).toContainText('Sign out of github.com?');
  await page.getByTestId('shell.dialog.confirm').click();
  await expect(page.getByTestId('accounts.list.signedOut')).toBeVisible();
  await expect(page.getByTestId('accounts.list.revoke')).toBeVisible();
  await expect(item).toHaveCount(0);
  await expect(page.getByTestId('accounts.list.empty')).toBeVisible();
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await page.clock.install();
    await openApp(page, app, {
      scenario: 'review',
      settings: { 'appearance.theme': kind, [pick]: theme },
    });
    await openAccounts(page);
    // The review scenario signs in to github.com, and with a token to gitlab.com (review Phase 3 plan §6.7).
    await expect(page.locator('[data-testid^="accounts.list.item."]')).toHaveCount(2);
    await page.screenshot({ path: testInfo.outputPath(`accounts-settings-${theme}.png`) });
    await page.getByTestId('accounts.list.signIn').click();
    await page.getByTestId('accounts.signIn.hostKind.enterprise').click();
    await page.getByTestId('accounts.signIn.host').fill('github.acme.internal');
    await page.getByTestId('accounts.signIn.clientId').fill('Iv1.acme');
    await page.screenshot({ path: testInfo.outputPath(`accounts-sign-in-${theme}.png`) });
    // The mock approves the flow 2 s after it starts: the page's clock stops first, so the code stays on screen
    // however long the screenshot takes. pauseAt jumps ahead before it stops; no flow has started yet.
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
    await page.getByTestId('accounts.signIn.start').click();
    await page.clock.runFor(100);
    await expect(page.getByTestId('accounts.signIn.code')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`accounts-code-${theme}.png`) });
  });
}
