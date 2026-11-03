import { expect, type Page } from '@playwright/test';
import { brand } from '@suite/brand';
import { formatDeepLink } from '@suite/contracts';

import { openApp, openPalette, test, type MockApp } from './_harness';

// Review Phase 2 plan §3.8 and §4.2 (PR 12; REVIEW-15, REVIEW-16, REVIEW-17) on the mock's `review` scenario (ana
// signed in to github.com; acme/shop's #128 waits for her review, #131 has new commits since her Approve; acme/docs'
// #12 was retargeted; #120 merged as e1e2e3f, approved). Home's Pull requests to test opens a row's panel; the palette
// verb "test" finds a pull request by number or branch; a review.testPullRequest link and a review.approvalFor link
// open their views after the sheet, and leave GitHub as it was: no session starts, and the gate still finds nothing
// posted on #128's head. A link to a host without an account (review focus 7) asks to sign in and opens nothing else.
// The egress side of review focus 7 is the e2e's (PR 13): the mock makes no connection to check.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000b001';
const sha = (prefix: string): string => prefix.padEnd(40, '0');
const link = (commandId: string, payload: unknown, project?: string, env?: string): string =>
  formatDeepLink({ commandId, project: project ?? null, env: env ?? null, payload }, brand.executableName);

/** A screenshot once the theme has finished switching (its colours transition). */
async function shoot(page: Page, path: string, colorScheme: 'light' | 'dark'): Promise<void> {
  await page.emulateMedia({ colorScheme });
  await page.waitForTimeout(500);
  await page.screenshot({ path });
}

/** The review scenario on Home, then the same page opened with `url` as if the OS had handed it over. */
async function openWithLink(page: Page, url: string): Promise<void> {
  await openApp(page, app, { scenario: 'review', home: true });
  await page.goto(`${app.url}?scenario=review&link=${encodeURIComponent(url)}`);
  await expect(page.getByTestId('shell.root')).toBeVisible();
  await expect(page.getByTestId('handoffs.sheet')).toBeVisible();
}

/** The approval view for #128's branch, through its own link: what GitHub holds for #128's head. */
async function expectNothingPostedOn128(page: Page): Promise<void> {
  await page.goto(
    `${app.url}?scenario=review&link=${encodeURIComponent(link('review.approvalFor', { branch: 'feature/refunds' }, 'shop'))}`,
  );
  await page.getByTestId('handoffs.sheet.open').click();
  await expect(page.getByTestId('review.approval.state')).toHaveAttribute('data-state', 'pending');
  await expect(page.getByTestId('review.approval.record')).toHaveCount(0);
  await expect(page.getByTestId('review.approval.approver')).toHaveCount(0);
}

test('Home lists pull requests to test, and a row opens its panel without starting a session', async ({
  page,
}, testInfo) => {
  await openApp(page, app, { scenario: 'review', home: true });
  const section = page.getByTestId('home.section.review-to-test');
  await expect(section).toBeVisible();
  const rows = section.locator('[data-testid^="review.home.item."]:not([data-testid$=".reason"])');
  await expect(rows.first()).toHaveAttribute('data-testid', 'review.home.item.acme/shop#131');
  await expect(page.getByTestId('review.home.item.acme/shop#131.reason')).toContainText('New commits');
  await expect(page.getByTestId('review.home.item.acme/docs#12.reason')).toContainText('New base');
  await expect(page.getByTestId('review.home.item.acme/shop#128')).toContainText('acme/shop #128');
  await section.scrollIntoViewIfNeeded();
  await shoot(page, testInfo.outputPath('home-to-test-dark.png'), 'dark');
  await shoot(page, testInfo.outputPath('home-to-test-light.png'), 'light');

  await page.getByTestId('review.home.item.acme/shop#128').click();
  await expect(page.getByTestId('shell.home')).toHaveCount(0);
  await expect(page.getByTestId('review.session.header')).toContainText('Add bulk refunds');
  await expect(page.getByTestId('review.session.startCard')).toBeVisible();
  await expect(page.getByTestId('review.checklist')).toHaveCount(0);
});

test('Home hides the section while signed out', async ({ page }) => {
  await openApp(page, app, { scenario: 'review-empty', home: true });
  await expect(page.getByTestId('shell.home')).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByTestId('home.section.review-to-test')).toHaveCount(0);
});

test('"test feature/refunds" and "test pr 131" in the palette open those pull requests', async ({ page }) => {
  await openApp(page, app, { scenario: 'review' });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP}`).click();

  await openPalette(page);
  await page.getByTestId('shell.palette.input').fill('test feature/refunds');
  await expect(page.getByTestId('shell.palette.verb.review.test')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('shell.palette')).toBeHidden();
  await expect(page.getByTestId('review.session.header')).toContainText('Add bulk refunds');
  await expect(page.getByTestId('review.session.startCard')).toBeVisible();

  await openPalette(page);
  await page.getByTestId('shell.palette.input').fill('test pr 131');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('review.session.header')).toContainText('#131');

  await openPalette(page);
  await page.getByTestId('shell.palette.input').fill('test feature/nothing-here');
  await page.keyboard.press('Enter');
  await expect(page.getByText('No open pull request from feature/nothing-here')).toBeVisible();
});

test('a review.testPullRequest link opens the panel after the sheet, and posts nothing', async ({ page }) => {
  await openWithLink(page, link('review.testPullRequest', { pr: '128' }, 'shop'));
  await expect(page.getByTestId('handoffs.sheet.message')).toContainText('pull request 128, ready to test');
  await expect(page.getByTestId('review.session.header')).toHaveCount(0);
  await page.getByTestId('handoffs.sheet.open').click();
  await expect(page.getByTestId('review.session.header')).toContainText('Add bulk refunds');
  await expect(page.getByTestId('review.session.startCard')).toBeVisible();
  await expect(page.getByTestId('review.checklist')).toHaveCount(0);
  await expectNothingPostedOn128(page);
});

test('a review.approvalFor link shows the sign-off for the deployed commit, and posts nothing', async ({
  page,
}, testInfo) => {
  await openWithLink(page, link('review.approvalFor', { sha: sha('e1e2e3f') }, 'shop', 'production'));
  await expect(page.getByTestId('handoffs.sheet.message')).toContainText('whether e1e2e3f was signed off');
  await expect(page.getByTestId('review.approval.dialog')).toHaveCount(0);
  await page.getByTestId('handoffs.sheet.open').click();
  const dialog = page.getByTestId('review.approval.dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('review.approval.state')).toHaveAttribute('data-state', 'approved');
  await expect(page.getByTestId('review.approval.summary')).toContainText('approved by @ana');
  await expect(page.getByTestId('review.approval.pull')).toContainText('#120 Add order export');
  await expect(page.getByTestId('review.approval.approver')).toContainText('@ana');
  await shoot(page, testInfo.outputPath('approval-dark.png'), 'dark');
  await shoot(page, testInfo.outputPath('approval-light.png'), 'light');

  await page.getByTestId('review.approval.close').click();
  await expect(dialog).toBeHidden();
  await expectNothingPostedOn128(page);
});

test('a link to a host without an account asks to sign in, and opens nothing else', async ({ page }) => {
  await openWithLink(page, link('review.testPullRequest', { pr: 'https://ghe.acme.dev/acme/shop/pull/5' }));
  await page.getByTestId('handoffs.sheet.open').click();
  await expect(page.getByTestId('review.view')).toBeVisible();
  await expect(page.getByTestId('review.empty.signedOut')).toBeVisible();
  await expect(page.getByTestId('accounts.signIn.dialog')).toHaveCount(0);
  await expect(page.getByTestId('review.session.startCard')).toHaveCount(0);
});
