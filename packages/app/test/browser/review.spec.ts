import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { openApp, openPalette, test, type MockApp } from './_harness';

// Review design §4 and §5.2 (WP 14.6): the review applet on the mock's `review` scenario (ana signed in to github.com,
// the shop Project's repository acme/shop with #128, #131 from a fork and approved two commits ago, #132 a draft whose
// head moves once a session starts, #134 ana's own on release/1.x with an invalid checklist) and `review-empty`
// (signed out). The list's groups and filters, opening a pull request's page and coming back, testing at a URL, the
// keyboard walk through the checklist, each verdict with its previews, Comment on your own pull request, the
// head-moved notice, a partial sign-off and Retry the rest, every empty state, axe (the pull list in Graphite too),
// and screenshots in Graphite and Graphite Light for the pull request. UI design pass (boards AirList, AirSession,
// AirFinish): the list and each pull request are pages of their own.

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

/** Opens a pull request's page from the list, going back to the list first from another one's page. */
async function openPull(page: Page, number: number): Promise<void> {
  const back = page.getByTestId('review.session.back');
  if (await back.isVisible()) await back.click();
  await page.getByTestId(`review.pulls.item.${number}`).click();
  await expect(page.getByTestId('review.session.header')).toBeVisible();
}

async function startSession(page: Page, number: number): Promise<void> {
  await openPull(page, number);
  await page.getByTestId('review.session.start').click();
  await expect(page.getByTestId('review.checklist')).toBeVisible();
}

/** Marks every step of the session with `result` by clicking its button (each row has Pass and Fail). */
async function markAll(page: Page, result: 'pass' | 'fail'): Promise<void> {
  const buttons = page.locator(`[data-testid^="review.step."][data-testid$=".${result}"]`);
  const count = await buttons.count();
  for (let i = 0; i < count; i++) await buttons.nth(i).click();
  await expect(page.getByTestId('review.checklist.progress')).toHaveText(`${count} of ${count} done`);
}

/** Refresh pull requests, from the palette (a pull request's page has no list menu). */
async function refresh(page: Page): Promise<void> {
  await openPalette(page);
  await page.getByTestId('shell.palette.input').fill('Refresh pull requests');
  await expect(page.getByTestId('shell.palette.item.review.refresh')).toBeVisible();
  await page.keyboard.press('Enter');
}

/** Picks a filter from the list's ··· menu. */
async function filter(page: Page, value: 'all' | 'reviewRequested' | 'mine'): Promise<void> {
  await page.getByTestId('review.pulls.header.more').click();
  await page.getByTestId(`review.pulls.filter.${value}`).click();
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

/** Unfolds "See exactly what's posted" in the finish dialog. */
async function showPreview(page: Page): Promise<void> {
  await page.getByTestId('review.finish.preview.toggle').click();
  await expect(page.getByTestId('review.finish.text.review')).toBeVisible();
}

const serious = async (page: Page, include?: string): Promise<string[]> => {
  const builder = new AxeBuilder({ page });
  const results = await (include ? builder.include(include) : builder).analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

const items = (page: Page) => page.locator('[role="option"][data-testid^="review.pulls.item."]');

test('lists the Project’s pull requests in groups and filters them', async ({ page }) => {
  await openReview(page);
  await expect(page.getByTestId('review.pulls.status')).toContainText('acme/shop');
  await expect(items(page)).toHaveCount(4);
  await expect(page.getByTestId('review.pulls.group.waiting')).toContainText('Waiting for you');
  await expect(page.getByTestId('review.pulls.item.131.reason')).toHaveText('New commits');
  await expect(page.getByTestId('review.pulls.item.131.action')).toHaveText('Test again');
  await expect(page.getByTestId('review.pulls.item.132')).toContainText('Draft');

  await filter(page, 'reviewRequested');
  await expect(items(page)).toHaveCount(2);
  await expect(page.getByTestId('review.pulls.item.134')).toHaveCount(0);
  await filter(page, 'mine');
  await expect(items(page)).toHaveCount(1);
  await expect(page.getByTestId('review.pulls.item.134')).toBeVisible();
  await filter(page, 'all');
  await expect(items(page)).toHaveCount(4);
});

test('opens a pull request from the keyboard and filters by typing', async ({ page }) => {
  await openReview(page);
  const list = page.getByTestId('review.pulls.list');
  await list.focus();
  // Waiting for you holds #128 and #131; #134 comes first under Everything else.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('review.session.header')).toContainText('Show stock on the product page');
  await expect(page.getByTestId('review.session.startCard')).toBeVisible();
  await page.getByTestId('review.session.back').click();
  await list.focus();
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

// Hunt 6 F8: a long address (a preview link with a token) truncates, its whole text in its title, and the column
// beside the checklist stays in the window.
test('truncates a long address under Testing on and keeps its column in the window', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await openReview(page);
  await startSession(page, 128);
  const long = `https://staging.acme.com/orders?preview_token=${'a1b2c3d4'.repeat(12)}#frag`;
  await page.getByTestId('review.target.url').click();
  await page.getByTestId('review.target.urlInput').fill(long);
  await page.keyboard.press('Enter');
  const value = page.getByTestId('review.target.value');
  await expect(value).toHaveAttribute('title', long);
  expect(await value.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  const overflowing = await page.evaluate(() =>
    ['review.session.progressCard', 'review.target', 'review.findings'].filter((id) => {
      const box = document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect();
      return box === undefined || box.right > window.innerWidth;
    }),
  );
  expect(overflowing).toEqual([]);
});

// Polish pass (2026-12-24): on a page taller than the window the progress bar shrank to nothing, and the empty state
// sat inside the page title's edge.
test('keeps the progress bar on a long page, and lines the empty state up with the title', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openReview(page);
  await openPull(page, 131);
  // h-1 (3.5px at the 14px base); it was 0 before.
  expect((await page.getByTestId('review.checklist.bar').boundingBox())?.height).toBeGreaterThan(3);

  await openReview(page, { project: false });
  const left = async (selector: string): Promise<number> =>
    page
      .locator(selector)
      .first()
      .evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return Math.round(range.getBoundingClientRect().left);
      });
  expect(await left('[data-testid="review.empty.noRepository"] h3')).toBe(
    await left('[data-testid="review.pulls.header"] h1'),
  );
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
  await expect(page.getByTestId('review.checklist.progress')).toHaveText('4 of 7 done');
  await expect(page.getByTestId('review.step.refunds.word')).toHaveText('Failed');
  // The note was saved: it is still there, as its first line, after the session is read again.
  await refresh(page);
  await expect(page.getByTestId('review.step.refunds.noteText')).toContainText('Second order stays paid');
});

test('approves, then signs off again with Request changes', async ({ page }) => {
  await openReview(page);
  await startSession(page, 128);
  await markAll(page, 'pass');
  await finish(page);
  await expect(page.getByTestId('review.finish.verdict.approve')).toHaveAttribute('aria-checked', 'true');
  await showPreview(page);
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
  await expect(page.getByTestId('review.session.signedOff')).toContainText('Approve');
  await page.getByTestId('review.session.back').click();
  await expect(page.getByTestId('review.pulls.item.128.reason')).toHaveText('Approved');

  await openPull(page, 128);
  await page.getByTestId('review.step.refunds').hover();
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
  await page.getByTestId('review.session.back').click();
  await expect(page.getByTestId('review.pulls.item.128.reason')).toHaveText('Changes asked');
});

test('offers only Comment on your own pull request', async ({ page }) => {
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
  await expect(page.getByTestId('review.finish.result')).toContainText('Posted: Comment.');
});

test('says the head moved on #132 and starts over at the new head', async ({ page }) => {
  await openReview(page);
  await startSession(page, 132);
  await refresh(page);
  await expect(page.getByTestId('review.banner.headMoved')).toContainText('d4c3b2a');
  // Start over is in the page's ··· menu.
  await page.getByTestId('review.session.header.more').click();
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
  await expect(page.getByTestId('review.empty.notFound')).toContainText(
    'Couldn’t find acme/legacy: it isn’t on GitHub, or the GitHub App isn’t installed on it.',
  );
  await expect(page.getByTestId('review.empty.secondary')).toHaveText('Install on GitHub');
  await chooseRepository(page, 'acme/limits');
  await expect(page.getByTestId('review.empty.rateLimited')).toBeVisible();
  await chooseRepository(page, 'https://github.com/acme/blog');
  await expect(page.getByTestId('review.empty.noPulls')).toContainText('acme/blog has no open pull requests');
  await chooseRepository(page, 'acme/shop');
  await expect(page.getByTestId('review.pulls.list')).toBeVisible();
  await filter(page, 'mine');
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
  await page.getByTestId('review.step.refunds').hover();
  await page.getByTestId('review.step.refunds.fail').click();
  expect(await serious(page, '[data-testid="review.view"]')).toEqual([]);
  await finish(page);
  await showPreview(page);
  expect(await serious(page, '[data-testid="review.finish.dialog"]')).toEqual([]);
});

test('passes axe on the pull list in Graphite, with a row active', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await openReview(page, { settings: { 'appearance.theme': 'dark', 'appearance.darkTheme': 'graphite' } });
  await page.getByTestId('review.pulls.list').focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('review.pulls.item.131')).toHaveAttribute('aria-selected', 'true');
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
    await page.getByTestId('review.step.refunds.note').blur();
    await page.screenshot({ path: testInfo.outputPath(`review-session-${theme}.png`) });
    await finish(page);
    await expect(page.getByTestId('review.finish.post')).toBeEnabled();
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

// The keyboard hunt of 2026-11-18, finding 11: each step replaces the control that took it, and focus goes to what
// replaced it: the pull requests, then the pull request's title.
test('choosing a repository focuses its pull requests, and opening one focuses its title', async ({
  page,
}) => {
  await openReview(page, { project: false });
  await page.getByTestId('review.empty.action').focus();
  await page.keyboard.press('Enter');
  await page.getByTestId('review.choose.input').fill('acme/shop');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('review.choose')).toBeHidden();
  await expect(page.getByTestId('review.pulls.list')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('review.session.title')).toBeFocused();
});
