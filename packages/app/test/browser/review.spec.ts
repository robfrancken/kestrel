import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { openApp, test, type MockApp } from './_harness';

// Review design §4 and §5.2 (WP 14.6): the review applet on the mock's `review` scenario (ana signed in to github.com,
// the shop Project's repository acme/shop with #128, #131 from a fork and approved two commits ago, #132 a draft whose
// head moves once a session starts, #134 ana's own on release/1.x with an invalid checklist) and `review-empty`
// (signed out). Filters, opening a pull request, testing at a URL, the keyboard walk through the checklist, each
// verdict with its previews, Comment only on your own pull request, the head-moved banner, a partial sign-off and
// Retry the rest, every empty state, axe (the pull list in Graphite too, a row selected), and screenshots in Graphite
// and Graphite Light for the pull request.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000b001';

/** Opens the app on a scenario, with the shop Project active unless `project` is false, and shows the review applet. */
async function openReview(
  page: Page,
  options: {
    scenario?: 'review' | 'review-empty';
    project?: boolean;
    settings?: Record<string, unknown>;
  } = {},
): Promise<void> {
  const scenario = options.scenario ?? 'review';
  await openApp(page, app, { scenario, settings: options.settings ?? {} });
  if (scenario === 'review' && options.project !== false) {
    await page.getByTestId('projects.picker.trigger').click();
    await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  }
  await page.getByTestId('shell.switcher.review').click();
  await expect(page.getByTestId('review.view')).toBeVisible();
}

async function openPull(page: Page, number: number): Promise<void> {
  await page.getByTestId(`review.pulls.item.${number}`).click();
  await expect(page.getByTestId('review.session.header')).toBeVisible();
}

async function startSession(page: Page, number: number): Promise<void> {
  await openPull(page, number);
  await page.getByTestId('review.session.start').click();
  await expect(page.getByTestId('review.checklist')).toBeVisible();
}

/** Marks every step of the session with `result` by clicking its radio. */
async function markAll(page: Page, result: 'pass' | 'fail' | 'blocked' | 'na'): Promise<void> {
  const radios = page.locator(`[data-testid^="review.step."][data-testid$=".${result}"]`);
  const count = await radios.count();
  for (let i = 0; i < count; i++) await radios.nth(i).click();
  await expect(page.getByTestId('review.checklist.progress')).toHaveText(`${count}/${count}`);
}

async function chooseRepository(page: Page, text: string): Promise<void> {
  await page.getByTestId('review.repo.picker').click();
  await page.getByTestId('review.repo.choose').click();
  await page.getByTestId('review.choose.input').fill(text);
  await page.getByTestId('review.choose.submit').click();
  await expect(page.getByTestId('review.choose')).toBeHidden();
}

async function finish(page: Page): Promise<void> {
  await page.getByTestId('review.finish').click();
  await expect(page.getByTestId('review.finish.dialog')).toBeVisible();
}

const serious = async (page: Page, include?: string): Promise<string[]> => {
  const builder = new AxeBuilder({ page });
  const results = await (include ? builder.include(include) : builder).analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

const items = (page: Page) => page.locator('[data-testid^="review.pulls.item."]');

test('lists the Project’s pull requests and filters them', async ({ page }) => {
  await openReview(page);
  await expect(page.getByTestId('review.repo.picker')).toContainText('acme/shop');
  await expect(items(page)).toHaveCount(4);
  await expect(page.getByTestId('review.pulls.item.131')).toContainText('Tested an earlier commit');
  await expect(page.getByTestId('review.pulls.item.132')).toContainText('Draft');
  await expect(page.getByTestId('review.empty.noSelection')).toBeVisible();

  await page.getByTestId('review.pulls.filter.reviewRequested').click();
  await expect(items(page)).toHaveCount(2);
  await expect(page.getByTestId('review.pulls.item.134')).toHaveCount(0);
  await page.getByTestId('review.pulls.filter.mine').click();
  await expect(items(page)).toHaveCount(1);
  await expect(page.getByTestId('review.pulls.item.134')).toBeVisible();
  await page.getByTestId('review.pulls.filter.all').click();
  await expect(items(page)).toHaveCount(4);
});

test('opens a pull request from the keyboard and filters by typing', async ({ page }) => {
  await openReview(page);
  const list = page.getByTestId('review.pulls.list');
  await list.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('review.session.header')).toContainText('Show stock on the product page');
  await expect(page.getByTestId('review.session.startCard')).toBeVisible();
  await page.keyboard.type('vat');
  await expect(items(page)).toHaveCount(1);
  await expect(page.getByTestId('review.pulls.item.131')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(items(page)).toHaveCount(4);
});

test('tests at a URL: https opens, a remote http address is copied', async ({ page }) => {
  await openReview(page);
  await startSession(page, 128);
  await page.getByTestId('review.target.url').click();
  await page.getByTestId('review.target.urlInput').fill('https://qa:hunter2@staging.acme.com/');
  await page.getByTestId('review.target.save').click();
  await expect(page.getByTestId('review.target.invalid')).toBeVisible();
  await page.getByTestId('review.target.urlInput').fill('https://staging.acme.com/');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('review.target.value')).toHaveText('https://staging.acme.com/');
  await expect(page.getByTestId('review.target.open')).toBeVisible();
  await page.getByTestId('review.target.change').click();
  await page.getByTestId('review.target.urlInput').fill('http://staging.acme.com:8080/');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('review.target.copy')).toBeVisible();
  await expect(page.getByTestId('review.target.open')).toHaveCount(0);
});

test('walks the checklist from the keyboard', async ({ page }) => {
  await openReview(page);
  await startSession(page, 128);
  await page.getByTestId('review.step.sign-in-as-the-seeded-admin.pass').focus();
  await page.keyboard.press('p');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('f');
  await expect(page.getByTestId('review.step.refunds')).toHaveAttribute('data-result', 'fail');
  await expect(page.getByTestId('review.step.refunds.note')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('review.step.refunds.note')).toBeFocused();
  await page.keyboard.type('Second order stays paid');
  await page.keyboard.press('Escape');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('b');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('n');
  await expect(page.getByTestId('review.step.sign-in-as-the-seeded-admin')).toHaveAttribute(
    'data-result',
    'pass',
  );
  await expect(page.locator('[data-testid^="review.step."][data-result="blocked"]')).toHaveCount(1);
  await expect(page.locator('[data-testid^="review.step."][data-result="na"]')).toHaveCount(1);
  await expect(page.getByTestId('review.checklist.progress')).toHaveText('4/7');
  // The note was saved: it is still there after the session is read again.
  await page.getByTestId('review.pulls.refresh').click();
  await expect(page.getByTestId('review.step.refunds.note')).toHaveValue('Second order stays paid');
});

test('approves, then signs off again with Request changes', async ({ page }) => {
  await openReview(page);
  await startSession(page, 128);
  await markAll(page, 'pass');
  await finish(page);
  await expect(page.getByTestId('review.finish.verdict.approve')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('review.finish.text.review')).toContainText('3f2a1c0');
  await page.getByTestId('review.finish.preview.record').click();
  await expect(page.getByTestId('review.finish.text.record')).toContainText('QA');
  await page.getByTestId('review.finish.preview.comment').click();
  await expect(page.getByTestId('review.finish.text.comment')).toBeVisible();
  await page.getByTestId('review.finish.summary').fill('Refunds work for me.');
  await expect(page.getByTestId('review.finish.post')).toBeEnabled();
  await page.getByTestId('review.finish.post').click();
  await expect(page.getByTestId('review.finish.result')).toContainText('Approve');
  await expect(page.getByTestId('review.finish.link.review')).toBeVisible();
  await expect(page.getByTestId('review.finish.link.record')).toBeVisible();
  await expect(page.getByTestId('review.finish.link.comment')).toBeVisible();
  await page.getByTestId('review.finish.close').click();
  await expect(page.getByTestId('review.pulls.item.128')).toContainText('Tested · Approved');

  await page.getByTestId('review.step.refunds.fail').click();
  await finish(page);
  await expect(page.getByTestId('review.finish.verdict.approve')).toBeDisabled();
  await expect(page.getByTestId('review.finish.verdict.approve.why')).toContainText('A step failed');
  await expect(page.getByTestId('review.finish.verdict.requestChanges')).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await page.getByTestId('review.finish.post').click();
  await expect(page.getByTestId('review.finish.result')).toContainText('Request changes');
  await page.getByTestId('review.finish.close').click();
  await expect(page.getByTestId('review.pulls.item.128')).toContainText('Changes requested');
});

test('offers only Comment only on your own pull request', async ({ page }) => {
  await openReview(page);
  await startSession(page, 134);
  await expect(page.getByTestId('review.banner.invalidChecklist')).toContainText('release/1.x');
  await markAll(page, 'pass');
  await finish(page);
  await expect(page.getByTestId('review.finish.verdict.approve')).toBeDisabled();
  await expect(page.getByTestId('review.finish.verdict.requestChanges')).toBeDisabled();
  await expect(page.getByTestId('review.finish.verdict.requestChanges.why')).toContainText(
    'You opened this pull request',
  );
  await expect(page.getByTestId('review.finish.verdict.comment')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('review.finish.warning.ownPullRequest')).toBeVisible();
  await page.getByTestId('review.finish.post').click();
  await expect(page.getByTestId('review.finish.result')).toContainText('Comment only');
});

test('says the head moved on #132 and starts over at the new head', async ({ page }) => {
  await openReview(page);
  await startSession(page, 132);
  await page.getByTestId('review.pulls.refresh').click();
  await expect(page.getByTestId('review.banner.headMoved')).toContainText('d4c3b2a');
  await page.getByTestId('review.banner.startOver').click();
  await page.getByTestId('shell.dialog.confirm').click();
  await expect(page.getByTestId('review.banner.headMoved')).toHaveCount(0);
  await expect(page.getByTestId('review.session.tested')).toContainText('d4c3b2a');
});

test('posts #131 for its tested commit anyway, then retries the part that failed', async ({ page }) => {
  await openReview(page);
  await openPull(page, 131);
  await expect(page.getByTestId('review.banner.headMoved')).toBeVisible();
  await finish(page);
  await expect(page.getByTestId('review.finish.warning.headMoved')).toBeVisible();
  await expect(page.getByTestId('review.finish.post')).toHaveText('Post for 5c4d3e2 anyway');
  await page.getByTestId('review.finish.post').click();
  await expect(page.getByTestId('review.finish.result')).toContainText('Only part');
  await expect(page.getByTestId('review.finish.link.record')).toHaveCount(0);
  await page.getByTestId('review.finish.retry').click();
  await expect(page.getByTestId('review.finish.link.record')).toBeVisible();
  await expect(page.getByTestId('review.finish.retry')).toHaveCount(0);
});

test('shows every empty state', async ({ page }) => {
  await openReview(page, { scenario: 'review-empty' });
  await expect(page.getByTestId('review.empty.signedOut')).toBeVisible();

  await openReview(page, { project: false });
  await expect(page.getByTestId('review.empty.noRepository')).toBeVisible();
  await page.getByTestId('review.empty.action').click();
  await page.getByTestId('review.choose.input').fill('not a repository at all');
  await page.getByTestId('review.choose.submit').click();
  await expect(page.getByTestId('review.choose.problem')).toBeVisible();
  await page.getByTestId('review.choose.input').fill('acme/legacy');
  await page.getByTestId('review.choose.submit').click();
  await expect(page.getByTestId('review.empty.notInstalled')).toBeVisible();
  await chooseRepository(page, 'acme/limits');
  await expect(page.getByTestId('review.empty.rateLimited')).toBeVisible();
  await chooseRepository(page, 'https://github.com/acme/blog');
  await expect(page.getByTestId('review.empty.noPulls')).toContainText('acme/blog has no open pull requests');
  await chooseRepository(page, 'acme/shop');
  await expect(page.getByTestId('review.empty.noSelection')).toBeVisible();
  await page.getByTestId('review.pulls.filter.mine').click();
  await expect(items(page)).toHaveCount(1);
  // The recent repositories are in the picker.
  await page.getByTestId('review.repo.picker').click();
  await expect(page.getByTestId('review.repo.item.acme/blog')).toBeVisible();
  await page.keyboard.press('Escape');
});

test('passes axe on the list, a session and the finish dialog', async ({ page }) => {
  await openReview(page);
  expect(await serious(page, '[data-testid="review.view"]')).toEqual([]);
  await startSession(page, 128);
  await page.getByTestId('review.step.refunds.fail').click();
  expect(await serious(page, '[data-testid="review.view"]')).toEqual([]);
  await finish(page);
  await expect(page.getByTestId('review.finish.text.review')).toBeVisible();
  expect(await serious(page, '[data-testid="review.finish.dialog"]')).toEqual([]);
});

test('passes axe on the pull list in Graphite, with a pull request selected', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await openReview(page, { settings: { 'appearance.theme': 'dark', 'appearance.darkTheme': 'graphite' } });
  await openPull(page, 128);
  await expect(page.getByTestId('review.pulls.item.128')).toHaveAttribute('aria-selected', 'true');
  expect(await serious(page, '[data-testid="review.pulls.list"]')).toEqual([]);
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openReview(page, { settings: { 'appearance.theme': kind, [pick]: theme } });
    await expect(items(page)).toHaveCount(4);
    await page.screenshot({ path: testInfo.outputPath(`review-list-${theme}.png`) });
    await startSession(page, 128);
    await page.getByTestId('review.target.url').click();
    await page.getByTestId('review.target.urlInput').fill('https://staging.acme.com/');
    await page.keyboard.press('Enter');
    await page.getByTestId('review.step.sign-in-as-the-seeded-admin.pass').click();
    await page.getByTestId('review.step.refunds.fail').click();
    await page.getByTestId('review.step.refunds.note').fill('Second order stays paid');
    await page.screenshot({ path: testInfo.outputPath(`review-session-${theme}.png`) });
    await finish(page);
    await expect(page.getByTestId('review.finish.text.review')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`review-finish-${theme}.png`) });
    await page.getByTestId('review.finish.close').click();
    await openPull(page, 131);
    await expect(page.getByTestId('review.banner.headMoved')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`review-head-moved-${theme}.png`) });
    await openReview(page, {
      scenario: 'review-empty',
      settings: { 'appearance.theme': kind, [pick]: theme },
    });
    await expect(page.getByTestId('review.empty.signedOut')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`review-signed-out-${theme}.png`) });
  });
}
