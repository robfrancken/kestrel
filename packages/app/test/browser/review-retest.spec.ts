import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { openApp, test, type MockApp } from './_harness';

// Review Phase 2 plan §3.1 and §3.2 (PR 9) on the mock's `review` scenario: #131 was approved at 5c4d3e2 and has two
// new commits touching its refunds step, so Update carries six results and marks one to re-test; acme/docs' #12 was
// approved against release and retargeted to main, so Approve waits for Update and Withdraw is offered. axe on both,
// and screenshots in Graphite and Graphite Light.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000b001';

async function openReview(page: Page, settings: Record<string, unknown> = {}): Promise<void> {
  await openApp(page, app, { scenario: 'review', settings });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  await page.getByTestId('shell.switcher.review').click();
  await expect(page.getByTestId('review.view')).toBeVisible();
}

/** Back to the list from a pull request's page, when one is open. */
async function backToList(page: Page): Promise<void> {
  const back = page.getByTestId('review.session.back');
  if (await back.isVisible()) await back.click();
}

async function openPull(page: Page, number: number): Promise<void> {
  await backToList(page);
  await page.getByTestId(`review.pulls.item.${number}`).click();
  await expect(page.getByTestId('review.session.header')).toBeVisible();
}

async function chooseRepository(page: Page, text: string): Promise<void> {
  await backToList(page);
  await page.getByTestId('review.repo.picker').click();
  await page.getByTestId('review.repo.choose').click();
  await page.getByTestId('review.choose.input').fill(text);
  await page.getByTestId('review.choose.submit').click();
  await expect(page.getByTestId('review.choose')).toBeHidden();
}

const serious = async (page: Page): Promise<string[]> => {
  const results = await new AxeBuilder({ page }).include('[data-testid="review.session"]').analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

test('Update on #131 carries what still holds and marks the step its commits touched', async ({ page }) => {
  await openReview(page);
  await openPull(page, 131);
  await expect(page.getByTestId('review.banner.compare')).toHaveText(
    '2 new commits since you tested 5c4d3e2, now at 9b8e7d1 · 1 step to re-test',
  );
  expect(await serious(page)).toEqual([]);
  await page.getByTestId('review.banner.update').click();
  await expect(page.getByTestId('review.step.refunds.retest')).toHaveText('To re-test');
  await expect(page.getByTestId('review.step.refunds.previous')).toHaveText('Was Pass at 5c4d3e2');
  await expect(page.getByTestId('review.step.sign-in-as-the-seeded-admin.carried')).toHaveText(
    'Carried from 5c4d3e2',
  );
  await expect(page.getByTestId('review.banner.headMoved')).toBeHidden();
  await expect(page.getByTestId('review.session.tested')).toContainText('9b8e7d1');
  expect(await serious(page)).toEqual([]);
  // Re-testing the step clears its marks.
  await page.getByTestId('review.step.refunds.pass').click();
  await expect(page.getByTestId('review.step.refunds.retest')).toBeHidden();
});

test("withdraws #12's QA check after its retarget, with one previewed post", async ({ page }) => {
  await openReview(page);
  await chooseRepository(page, 'acme/docs');
  await openPull(page, 12);
  await expect(page.getByTestId('review.banner.baseChanged')).toContainText('now targets main');
  expect(await serious(page)).toEqual([]);
  await page.getByTestId('review.finish').click();
  await expect(page.getByTestId('review.finish.verdict.approve')).toBeDisabled();
  await expect(page.getByTestId('review.finish.verdict.approve.why')).toHaveText(
    'The pull request now targets another base: update the session first.',
  );
  await expect(page.getByTestId('review.finish.warning.baseChanged')).toBeVisible();
  await page.getByTestId('review.finish.close').click();

  // Withdraw the check… is in the page's ··· menu.
  await page.getByTestId('review.session.header.more').click();
  await page.getByTestId('review.banner.withdraw').click();
  await expect(page.getByTestId('review.withdraw.preview')).toContainText('Base changed: test again');
  await page.getByTestId('review.withdraw.post').click();
  await expect(page.getByTestId('review.withdraw.result')).toBeVisible();
  await page.getByTestId('review.withdraw.close').click();
  await expect(page.getByTestId('review.withdraw.dialog')).toBeHidden();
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
    await openPull(page, 131);
    await expect(page.getByTestId('review.banner.compare')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`review-retest-banner-${theme}.png`) });
    await page.getByTestId('review.banner.update').click();
    await expect(page.getByTestId('review.step.refunds.retest')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`review-retest-updated-${theme}.png`) });
    await chooseRepository(page, 'acme/docs');
    await openPull(page, 12);
    await expect(page.getByTestId('review.banner.baseChanged')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`review-retest-base-${theme}.png`) });
    await page.getByTestId('review.session.header.more').click();
    await page.getByTestId('review.banner.withdraw').click();
    await expect(page.getByTestId('review.withdraw.preview')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`review-retest-withdraw-${theme}.png`) });
  });
}
