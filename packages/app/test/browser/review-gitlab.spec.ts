import { expect, type Page } from '@playwright/test';
import { brand } from '@suite/brand';
import { formatDeepLink } from '@suite/contracts';

import { openApp, runFromPalette, test, type MockApp } from './_harness';

// Review Phase 3 plan §3.3 and §3.4 (PR 12; REVIEW-22, REVIEW-23) on the mock. Signed out, the user signs in to
// gitlab.com with a code (the dialog says the api scope is asked for), opens acme/web/storefront's !12 and signs it off,
// in GitLab's words. A review.approvalFor link with `since` lists every pull request merged since the live commit, with
// no "approved by" beside a range that isn't approved, and posts nothing: the gate still finds nothing on #128's head.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const sha = (prefix: string): string => prefix.padEnd(40, '0');
const link = (commandId: string, payload: unknown, project?: string, env?: string): string =>
  formatDeepLink({ commandId, project: project ?? null, env: env ?? null, payload }, brand.executableName);

async function openLink(page: Page, url: string): Promise<void> {
  await page.goto(`${app.url}?scenario=review&link=${encodeURIComponent(url)}`);
  await expect(page.getByTestId('handoffs.sheet')).toBeVisible();
  await page.getByTestId('handoffs.sheet.open').click();
  await expect(page.getByTestId('review.approval.dialog')).toBeVisible();
}

test('signs in to gitlab.com with a code, then signs off !12 in GitLab’s words', async ({ page }) => {
  await openApp(page, app, { scenario: 'review-empty' });
  await page.getByTestId('shell.switcher.review').click();
  await expect(page.getByTestId('review.view')).toBeVisible();

  await runFromPalette(page, 'Sign in to GitHub or GitLab');
  await page.getByTestId('accounts.signIn.hostKind.gitlab').click();
  await expect(page.getByTestId('accounts.signIn.hostKind.gitlab')).toHaveAttribute('data-state', 'checked');
  await expect(page.getByTestId('accounts.signIn.dialog')).toContainText('Sign in to GitLab');
  await expect(page.getByTestId('accounts.signIn.scopeNote')).toContainText('api scope');
  await page.getByTestId('accounts.signIn.start').click();
  await expect(page.getByTestId('accounts.signIn.code')).toHaveText('WDJB-MJHT');
  await expect(page.getByTestId('accounts.signIn.open')).toContainText('Open GitLab');
  await expect(page.getByTestId('accounts.signIn.done')).toHaveText('Signed in to gitlab.com as @ana.', {
    timeout: 10_000,
  });
  await page.getByTestId('accounts.signIn.close').click();

  await page.getByTestId('review.repo.picker').click();
  await page.getByTestId('review.repo.choose').click();
  await page.getByTestId('review.choose.input').fill('https://gitlab.com/acme/web/storefront');
  await page.getByTestId('review.choose.submit').click();
  await expect(page.getByTestId('review.choose')).toBeHidden();

  await expect(page.getByTestId('review.pulls.item.12')).toContainText('!12');
  await page.getByTestId('review.pulls.item.12').click();
  await expect(page.getByTestId('review.session.header')).toContainText('!12');
  await expect(page.getByTestId('review.session.back')).toHaveText('Merge requests');
  await page.getByTestId('review.session.header.more').click();
  await expect(page.getByTestId('review.session.openOnGitHub')).toContainText('Open on GitLab');
  await page.keyboard.press('Escape');
  await page.getByTestId('review.session.start').click();
  await expect(page.getByTestId('review.checklist')).toBeVisible();
  const passes = page.locator('[data-testid^="review.step."][data-testid$=".pass"]');
  const count = await passes.count();
  for (let i = 0; i < count; i++) await passes.nth(i).click();
  await expect(page.getByTestId('review.checklist.progress')).toHaveText(`${count} of ${count} steps done.`);

  await page.getByTestId('review.finish').click();
  const dialog = page.getByTestId('review.finish.dialog');
  await expect(dialog).toContainText('Finish testing !12');
  await expect(page.getByTestId('review.finish.postHint')).toContainText('Posted on GitLab');
  await expect(page.getByTestId('review.finish.post')).toHaveText('Post to GitLab');
  await expect(page.getByTestId('review.finish.post')).toBeEnabled();
  await page.getByTestId('review.finish.post').click();
  await expect(page.getByTestId('review.finish.result')).toContainText('Approve');
});

test('a review.approvalFor link with since lists the range, names no approver beside it, and posts nothing', async ({
  page,
}) => {
  await openApp(page, app, { scenario: 'review', home: true });
  await openLink(
    page,
    link('review.approvalFor', { sha: sha('f0f1f2f'), since: sha('c0c0c0c') }, 'shop', 'production'),
  );
  await expect(page.getByTestId('review.approval.range')).toContainText('since c0c0c0c');
  await expect(page.getByTestId('review.approval.range.pull.120')).toContainText('#120');
  await expect(page.getByTestId('review.approval.range.pull.128')).toBeVisible();
  await expect(page.getByTestId('review.approval.approver')).toHaveCount(0);

  // The gate still finds nothing posted on #128's head.
  await openLink(page, link('review.approvalFor', { branch: 'feature/refunds' }, 'shop'));
  await expect(page.getByTestId('review.approval.state')).toHaveAttribute('data-state', 'pending');
  await expect(page.getByTestId('review.approval.record')).toHaveCount(0);
});
