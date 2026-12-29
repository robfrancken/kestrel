import { expect, type Page } from '@playwright/test';

import { type MockApp, openApp, test } from './_harness';

// 2.84.0: a connection a coding agent proposed over MCP, in the browser. The mock's `agent-proposal` scenario starts
// with claude-code's proposal for shop's Local environment: a quiet card at the top of the list of databases, Review
// opens the form filled from it with "Password from claude-code", and Save adds it and ends the proposal. Light and dark
// screenshots go to test-results/.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const NOTICE = 'connections.proposal.prop_migrationexplorer';

/** A screenshot in each scheme. Colours ease into a new scheme, so that is finished first. */
async function screenshots(page: Page, path: (scheme: string) => string): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => {
            for (const animation of document.getAnimations()) animation.finish();
            done();
          }),
        ),
    );
    await page.screenshot({ path: path(scheme) });
  }
}

test('a proposal shows at the top of the list, and Review fills the form with its password kept in the core', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { scenario: 'agent-proposal', errors });
  const notice = page.getByTestId(NOTICE);
  await expect(notice).toContainText(
    'claude-code suggested a database: mysql · root@127.0.0.1:3306/migrationexplorer',
  );
  await screenshots(page, (scheme) => testInfo.outputPath(`proposal-notice-${scheme}.png`));

  await page.getByTestId(`${NOTICE}.review`).click();
  await expect(page.getByTestId('connections.form.fromProposal')).toHaveText(
    'Suggested by claude-code. Nothing is saved until you press Save.',
  );
  const password = page.getByTestId('connections.form.secret.dbPassword');
  await expect(password).toHaveAttribute('placeholder', 'Password from claude-code');
  await expect(password).toBeDisabled();
  // Loaded: the main action is on once the filled form is valid.
  await expect(page.getByTestId('connections.form.saveAndConnect')).toBeEnabled();
  await screenshots(page, (scheme) => testInfo.outputPath(`proposal-form-${scheme}.png`));

  await page.getByTestId('connections.form.save').click();
  await expect(page.getByTestId('connections.welcome')).toBeVisible();
  await expect(page.getByTestId(NOTICE)).toHaveCount(0);
  // Saved into shop's Local environment, so it lists under shop, not under No Project.
  await expect(page.locator('[data-sonner-toast]', { hasText: 'migrationexplorer' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('Dismiss takes the card away and adds nothing', async ({ page }) => {
  await openApp(page, app, { scenario: 'agent-proposal' });
  await page.getByTestId(`${NOTICE}.dismiss`).click();
  await expect(page.getByTestId(NOTICE)).toHaveCount(0);
  await expect(page.getByTestId('connections.proposals')).toHaveCount(0);
  await expect(page.getByTestId('connections.welcome')).not.toContainText('migrationexplorer');
});
