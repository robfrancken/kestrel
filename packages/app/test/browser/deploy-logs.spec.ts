import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import type { Settings } from '@suite/contracts';

import { openApp, test, type MockApp } from './_harness';

// Deploy Phase 4 plan PR 5 (DEPLOY-39): the target's Logs tab on the mock's `deploy` scenario: this computer's deploys,
// step by step, and a link card into {applet.monitor}'s Logs tab, the server logs' one home (MON-30, D16); axe in
// Graphite and Graphite Light, with screenshots to test-results/ for the pull request.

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
  // The environment page's tabs (UI design pass, board OrbEnv).
  await page.getByTestId('deploy.tabs.logs').click();
  await expect(page.getByTestId('deploy.logs')).toBeVisible();
}

// The sidebar's Project switcher belongs to the projects feature, which its own specs check.
const serious = async (page: Page): Promise<string[]> => {
  const results = await new AxeBuilder({ page }).exclude('[data-testid="projects.picker.trigger"]').analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

test('shows this computer’s deploys step by step, and leads to {applet.monitor} for the server’s logs', async ({
  page,
}) => {
  await openLogs(page);
  await expect(page.getByTestId('deploy.logs.deploys.steps')).toBeVisible();
  await expect(page.getByTestId('deploy.logs.monitorLink')).toBeVisible();
  await page.getByTestId('deploy.logs.openMonitor').click();
  await expect(page.getByTestId('monitor.view')).toBeVisible();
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
    await expect(page.getByTestId('deploy.logs.deploys.steps')).toBeVisible();
    await expect(page.getByTestId('deploy.logs.monitorLink')).toBeVisible();
    expect(await serious(page)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`deploy-logs-${theme}.png`) });
  });
}
