import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import type { Settings } from '@suite/contracts';

import { openApp, test, type MockApp } from './_harness';

// Deploy Phase 4 plan PR 3 (DEPLOY-38, workflow 10): smoke checks on the mock's `deploy` scenario, where staging's live
// release is dep_seed_staging_1 and its recipe lists three checks (users passes, queue returns a string, orders-today
// fails). A succeeded deploy's run view lists them without running them; Run runs them on the press; each result shows
// as text; a failed run offers Roll back…, which opens the environment's Releases. The Smoke checks tab lists the
// environment's runs. Axe in Graphite and Graphite Light.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000b001';
const LIVE = 'dep_seed_staging_1';

/** Opens the app on the `deploy` scenario with shop active at staging, and shows the applet. */
async function openDeploy(page: Page, settings: Partial<Settings> = {}): Promise<void> {
  await openApp(page, app, { scenario: 'deploy', settings });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  await page.getByTestId('projects.environment.trigger').click();
  await page.getByTestId('projects.environment.staging').click();
  await page.getByTestId('shell.switcher.deploy').click();
  await expect(page.getByTestId('deploy.workbench')).toBeVisible();
}

const serious = async (page: Page): Promise<string[]> => {
  const results = await new AxeBuilder({ page })
    .exclude('[data-testid="projects.environment.trigger"]')
    .analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

test('a live deploy lists its checks unrun; Run shows each result as text, and a failure offers Roll back…', async ({
  page,
}) => {
  await openDeploy(page);
  await page.getByTestId(`deploy.activity.row.${LIVE}`).click();
  const smoke = page.getByTestId('deploy.smoke');
  await expect(smoke).toBeVisible();
  await expect(page.getByTestId('deploy.smoke.check.users')).toContainText('Not run');
  await expect(page.getByTestId('deploy.smoke.state')).toHaveCount(0);

  await page.getByTestId('deploy.smoke.run').click();
  await expect(page.getByTestId('deploy.smoke.state')).toHaveText('Failed');
  await expect(page.getByTestId('deploy.smoke.counts')).toHaveText('2 passed · 1 failed');
  await expect(page.getByTestId('deploy.smoke.check.users.result')).toHaveText('1 row · first value 1');
  await expect(page.getByTestId('deploy.smoke.check.orders-today.result')).toHaveText(
    '1 row · first value 0',
  );
  await expect(page.getByTestId('deploy.smoke.check.queue.result')).toHaveText('Returned a string');
  await expect(smoke).not.toContainText('redis');

  await page.getByTestId('deploy.smoke.rollback').click();
  await expect(page.getByTestId('deploy.tabs.releases')).toHaveAttribute('data-state', 'active');
  await expect(page.getByTestId('deploy.run')).toHaveCount(0);
});

test('the Smoke checks tab lists the environment’s runs, and runs against its live release', async ({
  page,
}) => {
  await openDeploy(page);
  // The tabs are on the environment's details page (UI design pass, board OrbEnv).
  await page.getByTestId('deploy.target.details').click();
  await page.getByTestId('deploy.tabs.smoke').click();
  await expect(page.getByTestId('deploy.smoke.none')).toContainText(
    'No smoke checks have run in Staging yet.',
  );
  await page.getByTestId('deploy.smoke.run').click();
  await expect(page.getByTestId('deploy.smoke.state')).toHaveText('Failed');
  const rows = page.locator('[data-testid^="deploy.smoke.history."]');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Run by you');
  // The Run button is reachable from the keyboard.
  await page.getByTestId('deploy.smoke.run').focus();
  await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(2);
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`axe and screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openDeploy(page, { 'appearance.theme': kind, [pick]: theme });
    await page.getByTestId(`deploy.activity.row.${LIVE}`).click();
    await page.getByTestId('deploy.smoke.run').click();
    await expect(page.getByTestId('deploy.smoke.rollback')).toBeVisible();
    expect(await serious(page)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`deploy-smoke-run-${theme}.png`) });
    await page.getByTestId('deploy.run.back').click();
    await page.getByTestId('deploy.target.details').click();
    await page.getByTestId('deploy.tabs.smoke').click();
    await expect(page.locator('[data-testid^="deploy.smoke.history."]')).toHaveCount(1);
    expect(await serious(page)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`deploy-smoke-tab-${theme}.png`), fullPage: true });
  });
}
