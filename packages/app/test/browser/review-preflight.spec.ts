import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { openApp, test, type MockApp } from './_harness';

// Review Phase 2 plan §3.5–§3.8 (WP 14.11, REVIEW-13, REVIEW-14, REVIEW-15, REVIEW-17) on the mock's `review`
// scenario: #128's preflight facts in the page's footer line (acme/shop's main requires nothing) and the recommended
// branch rules for ana, an admin, copied to the clipboard; #134's own-pull-request fact and its two checkboxes as steps
// under *From the pull request*; Copy link, from the page's ··· menu; Deploy this… after an Approve, which shows the deploy applet; axe; and screenshots in Graphite
// and Graphite Light.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000b001';

async function openReview(page: Page, settings: Record<string, unknown> = {}): Promise<void> {
  await openApp(page, app, { scenario: 'review', settings });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  await page.getByTestId('shell.switcher.review').click();
  await expect(page.getByTestId('review.view')).toBeVisible();
}

/** Opens a pull request's page from the list, going back to the list first from another one's page. */
async function openPull(page: Page, number: number): Promise<void> {
  const back = page.getByTestId('review.session.back');
  if (await back.isVisible()) await back.click();
  await page.getByTestId(`review.pulls.item.${number}`).click();
  await expect(page.getByTestId('review.session.header')).toBeVisible();
}

const clipboard = (page: Page): Promise<string> => page.evaluate(() => navigator.clipboard.readText());

test("warns that acme/shop's main requires nothing, and gives an admin the rules to copy", async ({
  page,
}) => {
  await openReview(page);
  await openPull(page, 128);
  await expect(page.getByTestId('review.preflight.advisoryOnly')).toHaveText(
    'acme/shop doesn’t require the QA check on main: your sign-off is a record only.',
  );
  await expect(page.getByTestId('review.preflight.reviewsNotRequired')).toHaveText(
    'main doesn’t require an approving review.',
  );
  await page.getByTestId('review.preflight.rules').click();
  await expect(page.getByTestId('review.rules.dialog')).toBeVisible();
  await expect(page.getByTestId('review.rules.text')).toContainText('"dismiss_stale_reviews_on_push": true');
  await expect(page.getByTestId('review.rules.open')).toBeVisible();
  await page.getByTestId('review.rules.copy').click();
  await expect.poll(() => clipboard(page)).toContain('"required_status_checks"');
  await page.getByTestId('review.rules.close').click();
  await expect(page.getByTestId('review.rules.dialog')).toBeHidden();
});

test("tests #134's own checkboxes under their heading, and says it's your own pull request", async ({
  page,
}) => {
  await openReview(page);
  await openPull(page, 134);
  await expect(page.getByTestId('review.preflight.ownPullRequest')).toBeVisible();
  await expect(page.getByTestId('review.preflight.rules')).toBeHidden();
  const toggle = page.getByTestId('review.checklist.pullSteps');
  await expect(toggle).toHaveAttribute('data-state', 'checked');
  await expect(page.getByTestId('review.session.pullSteps')).toContainText('2 checkboxes in its description');
  await expect(page.getByTestId('review.session.startCard')).toContainText(
    'Out-of-stock products say Back soon',
  );
  await page.getByTestId('review.session.start').click();
  await expect(page.getByTestId('review.checklist.fromPull')).toHaveText('From the pull request');
  await expect(page.getByTestId('review.step.pr-out-of-stock-products-say-back-soon')).toBeVisible();
  await expect(page.getByTestId('review.step.pr-the-badge-reads-well-on-a-phone')).toBeVisible();
});

test('starts #134 without its checkboxes when the toggle is off', async ({ page }) => {
  await openReview(page);
  await openPull(page, 134);
  await page.getByTestId('review.checklist.pullSteps').click();
  await expect(page.getByTestId('review.checklist.pullSteps')).toHaveAttribute('data-state', 'unchecked');
  await page.getByTestId('review.session.start').click();
  await expect(page.getByTestId('review.checklist')).toBeVisible();
  await expect(page.getByTestId('review.checklist.fromPull')).toHaveCount(0);
});

test('copies a link that opens the pull request for testing', async ({ page }) => {
  await openReview(page);
  await openPull(page, 128);
  await page.getByTestId('review.session.header.more').click();
  await page.getByTestId('review.session.copyLink').click();
  await expect.poll(() => clipboard(page)).toMatch(/^[a-z0-9-]+:\/\/review\/testPullRequest\?/);
  expect(await clipboard(page)).toContain('env=local');
});

test('offers Deploy this… after an Approve, and opens the deploy applet', async ({ page }) => {
  await openReview(page);
  await openPull(page, 128);
  await page.getByTestId('review.session.start').click();
  const passes = page.locator('[data-testid^="review.step."][data-testid$=".pass"]');
  const count = await passes.count();
  for (let i = 0; i < count; i++) await passes.nth(i).click();
  await page.getByTestId('review.finish').click();
  await expect(page.getByTestId('review.finish.dialog')).toBeVisible();
  await expect(page.getByTestId('review.finish.deploy')).toHaveCount(0);
  await expect(page.getByTestId('review.finish.post')).toBeEnabled();
  await page.getByTestId('review.finish.post').click();
  await expect(page.getByTestId('review.finish.result')).toContainText('Approve');
  await expect(page.getByTestId('review.finish.deploy')).toHaveText(/Deploy 3f2a1c0…/);
  await page.getByTestId('review.finish.deploy').click();
  await expect(page.getByTestId('review.finish.dialog')).toBeHidden();
  await expect(page.getByTestId('deploy.workbench')).toBeVisible();
});

test('has no serious axe violations in the footer line and the rules dialog', async ({ page }) => {
  await openReview(page);
  await openPull(page, 128);
  await expect(page.getByTestId('review.preflight.advisoryOnly')).toBeVisible();
  const serious = async (include: string): Promise<string[]> =>
    (await new AxeBuilder({ page }).include(include).analyze()).violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  expect(await serious('[data-testid="review.session"]')).toEqual([]);
  await page.getByTestId('review.preflight.rules').click();
  await expect(page.getByTestId('review.rules.dialog')).toBeVisible();
  expect(await serious('[data-testid="review.rules.dialog"]')).toEqual([]);
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openReview(page, { 'appearance.theme': kind, [pick]: theme });
    await openPull(page, 128);
    await expect(page.getByTestId('review.preflight.advisoryOnly')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`review-preflight-${theme}.png`) });
    await page.getByTestId('review.preflight.rules').click();
    await expect(page.getByTestId('review.rules.dialog')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`review-rules-${theme}.png`) });
    await page.getByTestId('review.rules.close').click();
    await openPull(page, 134);
    await expect(page.getByTestId('review.checklist.pullSteps')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`review-checkboxes-${theme}.png`) });
  });
}
