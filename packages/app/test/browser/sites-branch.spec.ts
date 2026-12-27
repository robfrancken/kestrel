import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { brand } from '@suite/brand';
import { formatDeepLink } from '@suite/contracts';

import { openApp, test, type MockApp } from './_harness';
import { showBranchPlan, siteMenu } from './_harness/sites';

// WP 13.12a (local sites design §12, "Browser", Phase 2): the Run branch dialog on the mock's `sites` scenario. A
// sites.runBranch link opens it pre-filled with its plan and runs nothing; Run shows each step's progress and the
// branch site under its main site; a `fail-<step>` branch fails at that step with the run log one click away;
// feature-x's dirty worktree is removed only once its name is typed. Axe on the dialog, and screenshots of the plan and
// the progress in Graphite and Graphite Light to test-results/ for the pull request.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000b001';
const FEATURE_X = '0191f0a0-0000-7000-8000-00000000e004';

const progress = (page: Page) => page.locator('[data-testid^="sites.branch.progress."]');

async function openSites(page: Page, settings: Record<string, unknown> = {}): Promise<void> {
  await openApp(page, app, { scenario: 'sites', settings });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  await expect(page.getByTestId('projects.environment.trigger')).toHaveAccessibleName(
    'Environment: Local (Local)',
  );
  await page.getByTestId('shell.switcher.sites').click();
  await expect(page.getByTestId('sites.header.name')).toHaveText('shop');
}

/** Opens Run branch from shop's header and types a branch; resolves once its plan is shown. */
async function planBranch(page: Page, branch: string): Promise<void> {
  await siteMenu(page, 'runBranch');
  await expect(page.getByTestId('sites.branch.dialog')).toBeVisible();
  await page.getByTestId('sites.branch.branch').fill(branch);
  await expect(page.getByTestId('sites.branch.opensAt')).toContainText(branch);
  await showBranchPlan(page);
  await expect(page.getByTestId('sites.branch.plan.step.worktree')).toContainText(branch);
}

test('a sites.runBranch link opens the dialog pre-filled with its plan, and runs nothing', async ({
  page,
}) => {
  await openApp(page, app, { scenario: 'sites', settings: { 'labs.projects': true } });
  const link = formatDeepLink(
    {
      commandId: 'sites.runBranch',
      project: 'shop',
      env: 'local',
      payload: { branch: 'pr-7', remoteRef: 'refs/pull/7/head' },
    },
    brand.executableName,
  );
  await page.goto(`${app.url}?scenario=sites&link=${encodeURIComponent(link)}`);
  await expect(page.getByTestId('handoffs.sheet')).toBeVisible();
  await expect(page.getByTestId('sites.branch.dialog')).toHaveCount(0);
  await page.getByTestId('handoffs.sheet.open').click();

  const dialog = page.getByTestId('sites.branch.dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('sites.branch.branch')).toHaveValue('pr-7');
  await showBranchPlan(page);
  await expect(page.getByTestId('sites.branch.plan.step.fetch')).toContainText('refs/pull/7/head');
  await expect(page.getByTestId('sites.branch.plan.step.fetch.network')).toBeVisible();
  await expect(page.getByTestId('sites.branch.database.seed')).toHaveAttribute('aria-checked', 'true');
  await expect(progress(page)).toHaveCount(0);
  await page.getByTestId('sites.branch.close').click();
  await expect(dialog).toBeHidden();
  // Nothing ran: no pr-7 site.
  await expect(page.getByTestId('sites.sidebar')).not.toContainText('pr-7');
});

// Hunt 4, finding 11: a long branch name truncates in Run's label, with the whole label as its title, and nothing
// in the dialog runs past its edge.
test('a long branch name keeps the Run a branch dialog within its edge', async ({ page }) => {
  const long = 'feature/JIRA-48213-backfill-missing-invoice-numbers-for-legacy-eu-customers';
  await openSites(page);
  await siteMenu(page, 'runBranch');
  const dialog = page.getByTestId('sites.branch.dialog');
  await expect(dialog).toBeVisible();
  await page.getByTestId('sites.branch.branch').fill(long);
  await expect(page.getByTestId('sites.branch.opensAt')).toBeVisible();
  const run = page.getByTestId('sites.branch.run');
  await expect(run).toHaveAttribute('title', `Run ${long}`);
  expect(await run.locator('span.truncate').evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  const edge = await dialog.boundingBox();
  for (const id of ['sites.branch.branch', 'sites.branch.opensAt', 'sites.branch.run']) {
    const box = await page.getByTestId(id).boundingBox();
    expect(box!.x + box!.width, id).toBeLessThanOrEqual(edge!.x + edge!.width);
  }
});

test('Run branch shows the plan, then each step’s progress, then the branch site under shop', async ({
  page,
}) => {
  await openSites(page);
  await planBranch(page, 'feature-y');
  await expect(page.getByTestId('sites.branch.plan.env.APP_URL')).toContainText('feature-y');
  await expect(page.getByTestId('sites.branch.plan.env.DATABASE_URL')).toContainText('••••');
  await expect(page.getByTestId('sites.branch.plan.sql')).toContainText('CREATE DATABASE');
  await expect(page.getByTestId('sites.branch.plan.step.vendor.network')).toBeVisible();
  expect(await serious(page)).toEqual([]);

  await page.getByTestId('sites.branch.run').click();
  await expect(progress(page).first()).toBeVisible();
  await expect(page.getByTestId('sites.branch.outcome')).toHaveText('feature-y is ready.');
  await expect(page.getByTestId('sites.branch.progress.start')).toHaveAttribute('data-state', 'done');
  await page.getByTestId('sites.branch.showSite').click();
  await expect(page.getByTestId('sites.header.name')).toHaveText('feature-y');
  await expect(page.getByTestId('sites.branch.line.branch')).toContainText('feature-y');
  await expect(page.getByTestId('sites.branch.line.worktree')).toContainText('shop.worktrees/feature-y');
  // Nested under shop, after feature-x.
  const project = page
    .getByTestId('sites.sidebar.section.project')
    .locator('[data-testid^="sites.sidebar.site."]');
  await expect(project).toHaveText([/^shop/, /^feature-x/, /^feature-y/]);
});

test('a run that fails names its step and the core’s reason, with the run log one click away', async ({
  page,
}) => {
  await openSites(page);
  await planBranch(page, 'fail-seed');
  await page.getByTestId('sites.branch.run').click();
  await expect(page.getByTestId('sites.branch.outcome')).toHaveText('Seed failed.');
  await expect(page.getByTestId('sites.branch.failure')).toHaveText('Seed failed');
  await expect(page.getByTestId('sites.branch.progress.seed')).toHaveAttribute('data-state', 'failed');
  await expect(page.getByTestId('sites.branch.progress.start')).toHaveAttribute('data-state', 'pending');
  await page.getByTestId('sites.branch.log').click();
  await expect(page.getByTestId('sites.branch.dialog')).toBeHidden();
  await expect(page.getByTestId('sites.logs.process.branch-run')).toHaveAttribute('data-state', 'checked');
  await expect(page.getByTestId('sites.logs.view')).toContainText('Seed failed: exit code 1');
  await expect(page.getByTestId('sites.branch.line.run')).toHaveText('The run failed at Seed');
});

test('removing a branch site with a dirty worktree waits for its name typed, and keeps the git branch', async ({
  page,
}) => {
  await openSites(page);
  await page.getByTestId(`sites.sidebar.site.${FEATURE_X}`).click();
  await expect(page.getByTestId('sites.branch.line.head')).toContainText('3f2a1c0');
  await page.getByTestId('sites.branch.line.remove').click();
  await expect(page.getByTestId('sites.branch.plan.warning.dirtyWorktree')).toBeVisible();
  await expect(page.getByTestId('sites.branch.plan.keepsBranch')).toContainText('never deletes a branch');
  await showBranchPlan(page);
  await expect(page.getByTestId('sites.branch.plan.sql')).toContainText('DROP DATABASE');
  const run = page.getByTestId('sites.branch.run');
  await expect(run).toBeDisabled();
  await page.getByTestId('sites.branch.typed').fill('feature');
  await expect(run).toBeDisabled();
  await page.getByTestId('sites.branch.typed').fill('feature-x');
  await expect(run).toBeEnabled();
  await run.click();
  // The core asks its own confirmation (destructive on a local environment).
  await page.getByTestId('projects.confirm.run').click();
  await expect(page.getByTestId('sites.branch.outcome')).toHaveText(
    'feature-x is removed. The git branch stays.',
  );
  await page.getByTestId('sites.branch.close').click();
  await expect(page.getByTestId(`sites.sidebar.site.${FEATURE_X}`)).toHaveCount(0);
});

const serious = async (page: Page): Promise<string[]> => {
  const results = await new AxeBuilder({ page }).include('[data-testid="sites.branch.dialog"]').analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openSites(page, { 'appearance.theme': kind, [pick]: theme });
    await planBranch(page, 'fail-seed');
    await page.screenshot({ path: testInfo.outputPath(`sites-branch-plan-${theme}.png`) });
    await page.getByTestId('sites.branch.run').click();
    await expect(page.getByTestId('sites.branch.outcome')).toHaveText('Seed failed.');
    await page.screenshot({ path: testInfo.outputPath(`sites-branch-failed-${theme}.png`) });
  });
}
