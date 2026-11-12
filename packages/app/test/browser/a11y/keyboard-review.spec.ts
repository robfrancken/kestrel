import { expect, type Page } from '@playwright/test';

import { openApp, test, type MockApp } from '../_harness';
import { activate, activateMenuItem, expectFocusRing, palette, tabTo } from './keyboard';

test.describe.configure({ timeout: 150_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

// Review design §4.1 and §4.4 (WP 14.6): choose a repository, open a pull request, work its checklist and sign it off,
// with the keyboard alone. The list is a listbox (↑/↓, ↵), each step's results a radio group (P, F, B, N; ↓ to the
// next step), the preview's tabs one stop with the arrows between them, and Finish… is ⌘↵.

test('keyboard only: choose a repository, test #128 and approve it', async ({ page }) => {
  await openApp(page, app, { scenario: 'review' });
  await activate(page, 'shell.switcher.review');
  await expect(page.getByTestId('review.empty.noRepository')).toBeVisible();

  await palette(page, 'Choose repository');
  await expect(page.getByTestId('review.choose.input')).toBeFocused();
  await page.keyboard.type('acme/shop');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('review.choose')).toBeHidden();

  await tabTo(page, 'review.pulls.list');
  await expectFocusRing(page);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('review.session.header')).toContainText('Add bulk refunds');

  await activate(page, 'review.session.start');
  await expect(page.getByTestId('review.checklist')).toBeVisible();
  await tabTo(page, 'review.step.sign-in-as-the-seeded-admin.results');
  await expectFocusRing(page);
  for (let i = 0; i < 7; i++) {
    await page.keyboard.press('p');
    await page.keyboard.press('ArrowDown');
  }
  await expect(page.getByTestId('review.checklist.progress')).toHaveText('7 of 7 steps done.');

  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByTestId('review.finish.dialog')).toBeVisible();
  await expect(page.getByTestId('review.finish.verdict.approve')).toHaveAttribute('aria-checked', 'true');
  // Exactly what's posted folds under a "More" toggle (UI-7). The preview's tabs are one stop: the arrows move
  // between them.
  await activate(page, 'review.finish.preview.toggle');
  await tabTo(page, 'review.finish.preview.review');
  await expectFocusRing(page);
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('review.finish.text.record')).toContainText('QA');
  await activate(page, 'review.finish.post');
  await expect(page.getByTestId('review.finish.result')).toContainText('Approve');
  await activate(page, 'review.finish.close');
  await expect(page.getByTestId('review.finish.dialog')).toBeHidden();
});

/** Chooses the repository from the palette, then opens the pull request from the list with the arrows and ↵. */
async function openPullByKeyboard(page: Page, repository: string, number: number): Promise<void> {
  await palette(page, 'Choose repository');
  await expect(page.getByTestId('review.choose.input')).toBeFocused();
  await page.keyboard.type(repository);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('review.choose')).toBeHidden();
  await tabTo(page, 'review.pulls.list');
  const list = page.getByTestId('review.pulls.list');
  const option = await page.getByTestId(`review.pulls.item.${number}`).getAttribute('id');
  for (let i = 0; i < 20 && (await list.getAttribute('aria-activedescendant')) !== option; i++)
    await page.keyboard.press('ArrowDown');
  await expect(list).toHaveAttribute('aria-activedescendant', option ?? '');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('review.session.header')).toBeVisible();
}

// Review Phase 2 plan §3.1 and §3.2 (PR 9): the head-moved banner's Update, and the retarget banner's Withdraw with its
// dialog, by keyboard.
test('keyboard only: update #131 to its head, and withdraw #12’s check after its retarget', async ({
  page,
}) => {
  await openApp(page, app, { scenario: 'review' });
  await activate(page, 'shell.switcher.review');
  await openPullByKeyboard(page, 'acme/shop', 131);
  await expect(page.getByTestId('review.banner.compare')).toContainText('1 step to re-test');
  await activate(page, 'review.banner.update');
  await expect(page.getByTestId('review.step.refunds.retest')).toBeVisible();

  await openPullByKeyboard(page, 'acme/docs', 12);
  await expect(page.getByTestId('review.banner.baseChanged')).toBeVisible();
  // Withdraw the check… is in the page's ··· menu (UI-7).
  await activateMenuItem(page, 'review.session.header.more', 'review.banner.withdraw');
  await expect(page.getByTestId('review.withdraw.preview')).toContainText('Base changed: test again');
  await activate(page, 'review.withdraw.post');
  await expect(page.getByTestId('review.withdraw.result')).toBeVisible();
  await activate(page, 'review.withdraw.close');
  await expect(page.getByTestId('review.withdraw.dialog')).toBeHidden();
});

// Review Phase 3 plan §3.1.1 (PR 10): the review window's strip, a blocked host allowed, a capture of the focused step
// (⇧⌘S on its row, as in the review window) and its viewer, by keyboard.
test('keyboard only: open #128 in a review window, allow a host, capture a step and read the capture', async ({
  page,
}) => {
  await openApp(page, app, { scenario: 'review' });
  await activate(page, 'shell.switcher.review');
  await openPullByKeyboard(page, 'acme/shop', 128);
  await activate(page, 'review.session.start');
  await expect(page.getByTestId('review.checklist')).toBeVisible();
  await activate(page, 'review.target.url');
  await expect(page.getByTestId('review.target.urlInput')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('https://staging.acme.test/orders');
  await page.keyboard.press('Enter');
  await activate(page, 'review.target.openWindow');
  await expect(page.getByTestId('review.window.strip')).toBeVisible();

  await activate(page, 'review.window.blocked');
  await activate(page, 'review.window.blocked.fonts.bunny.net:443.allow');
  await expect(page.getByTestId('review.window.blocked')).toContainText('2');

  // The step's own row takes the review window's capture shortcut.
  await tabTo(page, 'review.step.refunds.results');
  await page.keyboard.press('ControlOrMeta+Shift+S');
  const badge = page.getByTestId('review.step.refunds.capture').getByRole('button').first();
  await expect(badge).toContainText('console 2 · network 3');
  await activate(page, (await badge.getAttribute('data-testid')) ?? '');
  await expect(page.getByTestId('review.capture.viewer')).toBeVisible();
  await activate(page, 'review.capture.tab.network');
  await expect(page.getByTestId('review.capture.viewer')).toContainText('googletagmanager');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('review.capture.viewer')).toBeHidden();
});
