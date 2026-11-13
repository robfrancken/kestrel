import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import type { Settings } from '@suite/contracts';

import { openApp, test, type MockApp } from './_harness';

// Deploy Phase 4 plan PR 5 (DEPLOY-39): the target's Logs tab on the mock's `deploy` scenario. Staging's app log read
// from the end, as text, under the deploy that was live when its first line was written; nginx's access log merged in
// by time, each line named by its source; Follow appending the mock's new line, and off again once the tab is left;
// production's sources saying why they can't be read; axe in Graphite and Graphite Light, with screenshots to
// test-results/ for the pull request.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000b001';

/** Opens the app on the `deploy` scenario with shop's `environment` active, and shows its Logs tab. */
async function openLogs(
  page: Page,
  environment = 'staging',
  settings: Partial<Settings> = {},
): Promise<void> {
  await openApp(page, app, { scenario: 'deploy', settings });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  await page.getByTestId('projects.environment.trigger').click();
  await page.getByTestId(`projects.environment.${environment}`).click();
  await page.getByTestId('shell.switcher.deploy').click();
  await expect(page.getByTestId('deploy.workbench')).toBeVisible();
  // The environment page's tabs (UI design pass, board OrbEnv); Logs opens on Deploys, then The app (board OrbLogs).
  await page.getByTestId('deploy.tabs.logs').click();
  await expect(page.getByTestId('deploy.logs')).toBeVisible();
  await page.getByTestId('deploy.logs.segment.app').click();
}

// The sidebar's Project switcher belongs to the projects feature, which its own specs check.
const serious = async (page: Page): Promise<string[]> => {
  const results = await new AxeBuilder({ page }).exclude('[data-testid="projects.picker.trigger"]').analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

test('shows the app log as text under the live deploy, merges another source, and follows', async ({
  page,
}) => {
  await openLogs(page);
  const view = page.getByTestId('deploy.logs.view');
  await expect(view).toContainText('Order 1043 paid');
  await expect(view).toContainText('DB_PASSWORD=[masked]');
  await expect(view.locator('[data-log-marker]').first()).toContainText('Deploy');
  await expect(page.getByTestId('deploy.logs.source.app')).toHaveAttribute('aria-checked', 'true');

  await page.getByTestId('deploy.logs.source.phpFpm').click();
  await expect(view.locator('[data-log-line]', { hasText: 'pm.max_children' })).toContainText('PHP-FPM');

  const follow = page.getByTestId('deploy.logs.follow');
  await follow.click();
  await expect(follow).toHaveAttribute('aria-pressed', 'true');
  await expect(view).toContainText('Order 1044 paid');

  // Leaving the tab stops the follow; coming back reads the end again, not following.
  await page.getByTestId('deploy.tabs.releases').click();
  await page.getByTestId('deploy.tabs.logs').click();
  await page.getByTestId('deploy.logs.segment.app').click();
  await expect(page.getByTestId('deploy.logs.follow')).toHaveAttribute('aria-pressed', 'false');
  await expect(view).toContainText('Order 1043 paid');
});

test('says why each source it can’t read can’t be read', async ({ page }) => {
  await openLogs(page, 'production');
  await expect(page.getByTestId('deploy.logs.source.app')).toBeEnabled();
  await page.getByTestId('deploy.logs.segment.nginx').click();
  await expect(page.getByTestId('deploy.logs.source.nginxAccess')).toBeDisabled();
  await expect(page.getByTestId('deploy.logs.reason.nginxAccess')).toHaveText(
    'This environment has no site.',
  );
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`axe and a screenshot (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openLogs(page, 'staging', { 'appearance.theme': kind, [pick]: theme });
    await page.getByTestId('deploy.logs.segment.nginx').click();
    await page.getByTestId('deploy.logs.source.nginxError').click();
    await expect(page.getByTestId('deploy.logs.view')).toContainText('upstream timed out');
    expect(await serious(page)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`deploy-logs-${theme}.png`) });
  });
}
