import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import type { Settings } from '@suite/contracts';

import { openApp, test, type MockApp } from './_harness';

// Deploy Phase 4 plan PR 11 (§3.6; DEPLOY-43, Q11, Q12): the CI tab on the mock's `deploy` scenario, where staging's
// Server is reached directly and its `deploy` rung confirms. Set up opens a plan to read first; Install key and copy it
// shows the fingerprint and the CI secret's name, never the key, and applies after the rung's confirmation. Write
// workflow file names its path and writes nothing before the press. Axe in Graphite and Graphite Light. 2.69.0 (brief
// 2026-11-14, B3): the fleet environment (web-1, the migrate one, and web-2) set up for GitLab CI, every Server listed
// with its key line and state, and the include line with Copy.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000b001';

/** Opens the app on the `deploy` scenario with shop active at the environment, and shows its CI tab. */
async function openCi(page: Page, settings: Partial<Settings> = {}, environment = 'staging'): Promise<void> {
  await openApp(page, app, { scenario: 'deploy', settings });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  await page.getByTestId('projects.environment.trigger').click();
  await page.getByTestId(`projects.environment.${environment}`).click();
  await page.getByTestId('shell.switcher.deploy').click();
  await expect(page.getByTestId('deploy.workbench')).toBeVisible();
  // Push to deploy is a tab of the environment's page (UI design pass, boards OrbEnv and OrbCI).
  await page.getByTestId('deploy.tabs.ci').click();
  await expect(page.getByTestId('deploy.ci.state')).toHaveText('Not set up');
}

const serious = async (page: Page): Promise<string[]> => {
  const results = await new AxeBuilder({ page }).exclude('[data-testid="projects.picker.trigger"]').analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

/** Set up, then Install key and copy it, and the rung's confirmation. */
async function install(page: Page): Promise<void> {
  await page.getByTestId('deploy.ci.install').click();
  await expect(page.getByTestId('deploy.ci.plan')).toBeVisible();
  await page.getByTestId('deploy.ci.plan.apply').click();
  await expect(page.getByTestId('projects.confirm')).toBeVisible();
  await page.getByTestId('projects.confirm.run').click();
  await expect(page.getByTestId('deploy.ci.result')).toBeVisible();
}

test('Set up shows a plan; Install key and copy it shows the fingerprint and the secret’s name, never the key', async ({
  page,
}) => {
  await openCi(page);
  await expect(page.getByTestId('deploy.ci.gate')).toContainText('migration preview');
  await page.getByTestId('deploy.ci.install').click();
  const plan = page.getByTestId('deploy.ci.plan');
  await expect(plan).toBeVisible();
  await expect(page.getByTestId('deploy.ci.plan.fingerprint')).toHaveText(/^SHA256:/);
  await expect(page.getByTestId('deploy.ci.plan.variable')).toHaveText(/_DEPLOY_KEY$/);
  await expect(page.getByTestId('deploy.ci.plan.apply')).toHaveText(
    'Install key on shop-staging and copy it',
  );
  await expect(page.getByTestId('deploy.ci.plan.clipboard')).toContainText('macOS');
  await page.getByTestId('deploy.ci.plan.show.workflow').click();
  await expect(page.getByTestId('deploy.ci.plan.workflow')).toContainText('$GITHUB_SHA');
  const fingerprint = (await page.getByTestId('deploy.ci.plan.fingerprint').textContent()) ?? '';

  await page.getByTestId('deploy.ci.plan.apply').click();
  await expect(page.getByTestId('projects.confirm')).toBeVisible();
  await page.getByTestId('projects.confirm.run').click();
  await expect(page.getByTestId('deploy.ci.result')).toContainText('60 seconds');
  await expect(page.getByTestId('deploy.ci.result')).toContainText(fingerprint);
  await expect(page.getByTestId('deploy.ci.state')).toHaveText('Set up');
  await expect(page.getByTestId('deploy.ci.fingerprint')).toHaveText(fingerprint);
  await expect(page.locator('body')).not.toContainText('PRIVATE KEY');
});

test('Write workflow file names its path and writes on the press only', async ({ page }) => {
  await openCi(page);
  await install(page);
  await expect(page.getByTestId('deploy.ci.workflow.path')).toHaveText(
    /^\.github\/workflows\/.+-deploy-staging\.yml$/,
  );
  await expect(page.getByTestId('deploy.ci.workflow.state')).toHaveText('Not written yet');
  // The button is reachable from the keyboard.
  await page.getByTestId('deploy.ci.workflow.write').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('deploy.ci.workflow.state')).toHaveText('Up to date');
  await expect(page.getByTestId('deploy.ci.workflow.write')).toHaveCount(0);
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`axe and screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openCi(page, { 'appearance.theme': kind, [pick]: theme });
    expect(await serious(page)).toEqual([]);
    await page.getByTestId('deploy.ci.install').click();
    await expect(page.getByTestId('deploy.ci.plan')).toBeVisible();
    expect(await serious(page)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`deploy-ci-plan-${theme}.png`), fullPage: true });
    await page.getByTestId('deploy.ci.plan.apply').click();
    await page.getByTestId('projects.confirm.run').click();
    await expect(page.getByTestId('deploy.ci.result')).toBeVisible();
    expect(await serious(page)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`deploy-ci-set-up-${theme}.png`), fullPage: true });
  });
}

test('GitLab CI on several Servers: each Server’s key line, their states, and the include line', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openCi(page, {}, 'fleet');
  await page.getByTestId('deploy.ci.provider.gitlab').click();
  await expect(page.getByTestId('deploy.ci.provider.gitlab')).toHaveAttribute('data-state', 'on');
  await page.getByTestId('deploy.ci.install').click();
  await expect(page.getByTestId('deploy.ci.plan.places').locator('li')).toHaveCount(2);
  await expect(page.getByTestId('deploy.ci.plan.places').locator('li').first()).toContainText(
    'runs the migrations',
  );
  await expect(page.getByTestId('deploy.ci.plan.secret')).toContainText('type File, Protected');
  await expect(page.getByTestId('deploy.ci.plan.apply')).toHaveText(
    'Install key on web-1, web-2 and copy it',
  );
  expect(await serious(page)).toEqual([]);
  await page.getByTestId('deploy.ci.plan.apply').click();
  await page.getByTestId('projects.confirm.typed').fill('fleet');
  await page.getByTestId('projects.confirm.run').click();
  await expect(page.getByTestId('deploy.ci.result')).toBeVisible();
  await expect(page.getByTestId('deploy.ci.places').getByTestId('deploy.ci.place.state')).toHaveText([
    'Set up',
    'Set up',
  ]);
  await expect(page.getByTestId('deploy.ci.include.text')).toContainText(
    /include:\n {2}- local: '\.gitlab\/ci\/.+-deploy-fleet\.yml'/,
  );
  await expect(page.getByTestId('deploy.ci.include.copy')).toBeVisible();
  expect(await serious(page)).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('deploy-ci-fleet-gitlab.png'), fullPage: true });
});
