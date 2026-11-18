import { expect, type Page } from '@playwright/test';

import { openApp, test, type MockApp } from './_harness';
import { showBranchPlan } from './_harness/sites';

// Review design §3.4 and §4.1 (WP 14.7): Run locally through sites, on the mock's `review` scenario (the shop
// Project's repository acme/shop, #128 by ana-dev). Run locally hands the pull request to sites' Run branch dialog,
// pre-filled with pr-128 and refs/pull/128/head, which runs nothing until Run; after Run the target bar follows the
// run the mock's sites.branches.* play, then offers Open in {applet.sites}. Without a Project for the repository it
// offers Open a project folder…. sites registers sites.runBranch with that dialog in its Phase 2 UI (WP 13.12, test
// ids from the local sites design §11): until then the target bar offers only Test at a URL… and these cases skip.
// The unit tests (features/pulls/__tests__/site.test.ts) cover the same flow with a stand-in hand-off.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000b001';
const NEEDS_RUN_BRANCH = 'sites registers sites.runBranch with its Run branch dialog in WP 13.12';

async function openReview(page: Page, options: { project?: boolean } = {}): Promise<void> {
  await openApp(page, app, { scenario: 'review' });
  if (options.project !== false) {
    await page.getByTestId('projects.picker.trigger').click();
    await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  }
  await page.getByTestId('shell.switcher.review').click();
  await expect(page.getByTestId('review.view')).toBeVisible();
}

async function startSession(page: Page, number: number): Promise<void> {
  await page.getByTestId(`review.pulls.item.${number}`).click();
  await expect(page.getByTestId('review.session.header')).toBeVisible();
  await page.getByTestId('review.session.start').click();
  await expect(page.getByTestId('review.checklist')).toBeVisible();
}

/** Whether the target bar offers to run the branch: Test at a URL… is always there, Run locally only with sites'. */
async function runLocallyOffered(page: Page): Promise<boolean> {
  await expect(page.getByTestId('review.target.url')).toBeVisible();
  const offers = page
    .getByTestId('review.target.runLocally')
    .or(page.getByTestId('review.target.openProject'));
  return (await offers.count()) > 0;
}

test("Run locally opens sites' Run branch dialog pre-filled with #128, and the target bar follows the run", async ({
  page,
}) => {
  await openReview(page);
  await startSession(page, 128);
  test.skip(!(await runLocallyOffered(page)), NEEDS_RUN_BRANCH);

  await page.getByTestId('review.target.runLocally').click();
  const dialog = page.getByTestId('sites.branch.dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('sites.branch.branch')).toHaveValue('pr-128');
  await showBranchPlan(page);
  await expect(page.getByTestId('sites.branch.plan.step.fetch')).toContainText('refs/pull/128/head');
  // Nothing runs on arrival.
  await expect(page.locator('[data-testid^="sites.branch.progress."]')).toHaveCount(0);

  await page.getByTestId('sites.branch.run').click();
  await expect(page.locator('[data-testid^="sites.branch.progress."]').first()).toBeVisible();
  if (await dialog.isVisible()) await page.keyboard.press('Escape');
  await page.getByTestId('shell.switcher.review').click();
  await expect(page.getByTestId('review.target.site')).toBeVisible();
  // The review scenario's shop Project has no main site, so the branch site is set up without a web process.
  await expect(
    page.getByTestId('review.target.value').or(page.getByTestId('review.target.idle')),
  ).toBeVisible();
  await page.getByTestId('review.target.openInSites').click();
  await expect(page.getByTestId('shell.switcher.sites')).toHaveAttribute('aria-current', 'page');
});

test('without a Project for the repository, Run locally offers Open a project folder…', async ({ page }) => {
  await openReview(page, { project: false });
  await page.getByTestId('review.empty.action').click();
  await page.getByTestId('review.choose.input').fill('acme/shop');
  await page.getByTestId('review.choose.submit').click();
  await expect(page.getByTestId('review.choose')).toBeHidden();
  await startSession(page, 128);
  test.skip(!(await runLocallyOffered(page)), NEEDS_RUN_BRANCH);

  await expect(page.getByTestId('review.target.runLocally')).toHaveCount(0);
  // Its label, with a line under it saying why.
  await expect(page.getByTestId('review.target.openProject')).toContainText('Open a project folder…');
});
