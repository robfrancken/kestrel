import type { Page } from 'playwright';

import { framed, rest, runCommand, settle, SHOP_PROJECT, stepUntil, type Scene } from './harness.ts';

// The review applet (the review/ pages), on the mock's `review` scenario (ana signed in to github.com; the shop
// Project's repository acme/shop with #128, #131, #132 and #134) and `review-empty` (signed out). The browser specs
// (packages/app/test/browser/review*.spec.ts) take the same paths.

const REFUNDS = 'refunds';
const SIGN_IN = 'sign-in-as-the-seeded-admin';

/** Makes shop the window's Project (unless `project` is false) and opens the review applet. */
async function openReview(page: Page, project = true): Promise<void> {
  if (project) {
    await page.getByTestId('projects.picker.trigger').click();
    await page.getByTestId(`projects.picker.project.${SHOP_PROJECT}`).click();
  }
  await page.getByTestId('shell.switcher.review').click();
  await page.getByTestId('review.view').waitFor();
}

/** Back to the list of pull requests from a pull request's page, when one is open. */
async function backToList(page: Page): Promise<void> {
  const back = page.getByTestId('review.session.back');
  if (await back.isVisible()) await back.click();
  await page.getByTestId('review.pulls.list').waitFor();
}

/** Opens a pull request's page from the list (going back to the list first from another one's page). */
async function openPull(page: Page, number: number): Promise<void> {
  await backToList(page);
  await page.getByTestId(`review.pulls.item.${number}`).click();
  await page.getByTestId('review.session.header').waitFor();
}

/** Opens a pull request (#128 unless given) and starts testing it with its checklist. */
async function startSession(page: Page, number = 128): Promise<void> {
  await openPull(page, number);
  await page.getByTestId('review.session.start').click();
  await page.getByTestId('review.checklist').waitFor();
}

async function setTarget(page: Page, url: string): Promise<void> {
  await page.getByTestId('review.target.url').click();
  await page.getByTestId('review.target.urlInput').fill(url);
  await page.getByTestId('review.target.save').click();
  await page.getByTestId('review.target.value').waitFor();
}

/** Marks every step Pass. */
async function passAll(page: Page): Promise<void> {
  const passes = page.locator('[data-testid^="review.step."][data-testid$=".pass"]');
  const count = await passes.count();
  for (let i = 0; i < count; i++) await passes.nth(i).click();
  await page
    .getByTestId('review.checklist.progress')
    .filter({ hasText: `${count} of ${count} steps done.` })
    .waitFor();
}

/** Opens the Finish testing dialog with every step passed: It works, a note, and who sees it once its preview is in. */
async function finishApproved(page: Page, summary: string): Promise<void> {
  await passAll(page);
  await page.getByTestId('review.finish').click();
  await page.getByTestId('review.finish.dialog').waitFor();
  await page.getByTestId('review.finish.summary').fill(summary);
  await page.getByTestId('review.finish.postHint').waitFor();
}

/** A picture drawn on a canvas in the page: a gradient with a light bar, as a PNG. */
async function drawn(page: Page, width: number, height: number): Promise<Buffer> {
  const base64 = await page.evaluate(
    ({ width, height }) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d')!;
      const gradient = context.createLinearGradient(0, 0, width, height);
      gradient.addColorStop(0, '#2f6fed');
      gradient.addColorStop(1, '#f2a33a');
      context.fillStyle = gradient;
      context.fillRect(0, 0, width, height);
      context.fillStyle = '#ffffff';
      context.fillRect(width / 8, height / 4, width / 2, height / 6);
      const url = canvas.toDataURL('image/png');
      return url.slice(url.indexOf(',') + 1);
    },
    { width, height },
  );
  return Buffer.from(base64, 'base64');
}

/** #128 tested at a URL, open in a review window (the mock opens none, but keeps its state). */
async function openWindow(page: Page): Promise<void> {
  await openReview(page);
  await startSession(page);
  await setTarget(page, 'https://staging.acme.test/orders?page=2');
  await page.getByTestId('review.target.openWindow').click();
  await page.getByTestId('review.window.strip').waitFor();
}

/** Moves a paused clock on to `at`, firing the timers due on the way. */
async function moveTo(page: Page, at: number): Promise<void> {
  await page.clock.fastForward(at - (await page.evaluate(() => Date.now())));
}

export const SCENES: Scene[] = [
  // The applet's main shot (review/index.md): #128 tested at a URL, its first two steps passed.
  {
    name: 'review-session',
    scenario: 'review',
    async run(page) {
      await openReview(page);
      await startSession(page);
      await setTarget(page, 'https://staging.acme.com/');
      await page.getByTestId(`review.step.${SIGN_IN}.pass`).click();
      await page.getByTestId(`review.step.${REFUNDS}.pass`).click();
      await page.getByTestId('review.checklist.progress').filter({ hasText: '2 of' }).waitFor();
      await settle(page);
    },
  },

  // The page of pull requests (review/pull-requests.md): #128 signed off with Approve, then #134 being tested.
  framed(
    ['review.pulls'],
    {
      name: 'review-list',
      scenario: 'review',
      lightOnly: true,
      async run(page) {
        await openReview(page);
        await startSession(page);
        await finishApproved(page, 'Refunds work for me.');
        await page.getByTestId('review.finish.post').click();
        await page.getByTestId('review.finish.result').waitFor();
        await page.getByTestId('review.finish.close').click();
        await startSession(page, 134);
        await backToList(page);
        await page.getByTestId('review.pulls.item.128').filter({ hasText: 'you approved it' }).waitFor();
        await page
          .getByTestId('review.pulls.item.134')
          .filter({ hasText: 'you started testing it' })
          .waitFor();
        await settle(page);
      },
    },
    0,
  ),

  // Signing in (review/accounts.md, review/gitlab.md), signed out.
  framed(['accounts.signIn.dialog'], {
    name: 'review-sign-in',
    scenario: 'review-empty',
    lightOnly: true,
    async run(page) {
      await openReview(page, false);
      await runCommand(page, 'Sign in to GitHub');
      await page.getByTestId('accounts.signIn.start').waitFor();
      await settle(page);
    },
  }),
  framed(['accounts.signIn.dialog'], {
    name: 'review-device-code',
    scenario: 'review-empty',
    lightOnly: true,
    // The mock approves the code 2 s after it's shown. The clock stops at 09:42 before Sign in with a code, so the
    // code stays on screen, and works until 09:57. (A pause far past the 09:30 start would fire hours of the app's timers.)
    liveClock: true,
    async run(page) {
      await openReview(page, false);
      await runCommand(page, 'Sign in to GitHub');
      await page.getByTestId('accounts.signIn.start').waitFor();
      await page.clock.pauseAt(new Date('2026-10-14T09:42:00Z'));
      await page.getByTestId('accounts.signIn.start').click();
      const waiting = page.getByTestId('accounts.signIn.waiting');
      await stepUntil(waiting);
      await waiting.waitFor();
      await page.getByTestId('accounts.signIn.code').filter({ hasText: 'WDJB-MJHT' }).waitFor();
      await settle(page);
    },
  }),
  framed(['accounts.signIn.dialog'], {
    name: 'review-gitlab-sign-in',
    scenario: 'review-empty',
    lightOnly: true,
    async run(page) {
      await openReview(page, false);
      await runCommand(page, 'Sign in to GitHub or GitLab');
      await page.getByTestId('accounts.signIn.hostKind.gitlab').click();
      await page.getByTestId('accounts.signIn.scopeNote').waitFor();
      await settle(page);
    },
  }),

  // Home's review row (review/links.md).
  framed(['home.section.tools'], {
    name: 'review-home',
    scenario: 'review',
    home: true,
    lightOnly: true,
    async run(page) {
      await page.getByTestId('projects.picker.trigger').click();
      await page.getByTestId(`projects.picker.project.${SHOP_PROJECT}`).click();
      await page.getByTestId('home.tool.review.state').getByText('waiting for you to test').waitFor();
      await rest(page);
    },
  }),

  // The target bar and the checklist (review/testing.md).
  framed(
    ['review.target'],
    {
      name: 'review-target',
      scenario: 'review',
      lightOnly: true,
      async run(page) {
        await openReview(page);
        await startSession(page);
        await setTarget(page, 'http://127.0.0.1:8200');
        await page.getByTestId('review.target.open').waitFor();
        await settle(page);
      },
    },
    8,
  ),
  framed(['review.checklist'], {
    name: 'review-checklist',
    scenario: 'review',
    lightOnly: true,
    async run(page) {
      // A taller window, so the whole checklist and Add a step fit.
      await page.setViewportSize({ width: 1280, height: 1100 });
      await openReview(page);
      await startSession(page);
      await page.getByTestId(`review.step.${SIGN_IN}.pass`).click();
      await page.getByTestId(`review.step.${REFUNDS}.fail`).click();
      await page.getByTestId(`review.step.${REFUNDS}.note`).fill('The second order stays paid');
      // Once it loses the focus, the note reads as its first line.
      await page.getByTestId(`review.step.${REFUNDS}.note`).blur();
      await page.getByTestId(`review.step.${REFUNDS}.noteText`).waitFor();
      await page.getByTestId('review.step.add').scrollIntoViewIfNeeded();
      await settle(page);
    },
  }),

  // Evidence (review/evidence.md): two screenshots on the refunds step, the viewer open on the first, over the step.
  {
    name: 'review-evidence',
    scenario: 'review',
    lightOnly: true,
    async run(page) {
      await openReview(page);
      await startSession(page);
      const chooser = page.waitForEvent('filechooser');
      await page.getByTestId(`review.step.${REFUNDS}.evidence.add`).click();
      await (
        await chooser
      ).setFiles([
        { name: 'before.png', mimeType: 'image/png', buffer: await drawn(page, 1440, 900) },
        { name: 'after.png', mimeType: 'image/png', buffer: await drawn(page, 640, 400) },
      ]);
      const thumbs = page.locator(
        `[data-testid^="review.step.${REFUNDS}.evidence."]:not([data-testid$=".add"]):not([data-testid$=".file"])`,
      );
      await thumbs.nth(1).locator('img').waitFor();
      await thumbs.first().click();
      const image = page.getByTestId('review.evidence.image');
      await image.waitFor();
      await image.evaluate((img: HTMLImageElement) => img.decode());
      await page.getByTestId('review.evidence.caption').filter({ hasText: '1 of 2' }).waitFor();
      await settle(page);
    },
  },

  // Signing off (review/signing-off.md).
  framed(['review.finish.dialog'], {
    name: 'review-finish',
    scenario: 'review',
    lightOnly: true,
    async run(page) {
      await openReview(page);
      await startSession(page);
      await finishApproved(page, 'Refunds work for me: two orders at once, and the same order twice.');
      await settle(page);
    },
  }),

  // An exploratory session (review/exploratory.md): two notes, and the timer at 12:40 of 30 min.
  framed(['review.explore'], {
    name: 'review-explore',
    scenario: 'review',
    lightOnly: true,
    // The clock stops at 09:42 as the timer starts, then moves on by hand to each note (4:12 and 9:05) and to 12:40.
    liveClock: true,
    async run(page) {
      await openReview(page);
      await openPull(page, 128);
      await page.getByTestId('review.checklist.picker').click();
      await page.getByTestId('review.checklist.explore').click();
      await page
        .getByTestId('review.explore.charter')
        .fill('Explore refunds with partial payments to find rounding errors');
      await page.getByTestId('review.explore.minutes').selectOption('30');
      await page.getByTestId('review.explore.use').click();
      await page.getByTestId('review.session.start').click();
      await page.getByTestId('review.explore').waitFor();

      const start = Date.parse('2026-10-14T09:42:00Z');
      await page.clock.pauseAt(start);
      const toggle = page.getByTestId('review.explore.timer.toggle');
      await toggle.click();
      const pause = toggle.filter({ hasText: 'Pause' });
      await stepUntil(pause);
      await pause.waitFor();

      const composer = page.getByTestId('review.explore.note.text');
      const notes = page.locator('[data-testid^="review.explore.note."][data-kind]');
      const note = async (seconds: number, kind: 'bug' | 'question', text: string, count: number) => {
        await moveTo(page, start + seconds * 1000);
        await page.getByTestId('review.explore.note.add').click();
        await page.getByTestId(`review.explore.note.kind.${kind}`).click();
        await composer.fill(text);
        await page.getByTestId('review.explore.note.save').click();
        await stepUntil(notes.nth(count - 1));
        await composer.waitFor({ state: 'detached' });
      };
      await note(252, 'bug', 'Refunding 0.10 twice leaves 0.01 behind', 1);
      await note(545, 'question', 'Should refunding a discounted order give back the discount too?', 2);
      // Half a second past 12:40, so the shown second doesn't depend on how long the timer took to start.
      await moveTo(page, start + 760_500);
      await page.getByTestId('review.explore.timer').filter({ hasText: '12:40 of 30 min' }).waitFor();
      await settle(page);
    },
  }),

  // The review window's strip and a capture (review/review-window.md).
  framed(['review.target', 'review.window.strip', 'review.window.blockedList'], {
    name: 'review-window-strip',
    scenario: 'review',
    lightOnly: true,
    async run(page) {
      await openWindow(page);
      await page.getByTestId('review.window.blocked').click();
      await page.getByTestId('review.window.blockedList').waitFor();
      await rest(page);
    },
  }),
  framed(['review.capture.viewer'], {
    name: 'review-capture',
    scenario: 'review',
    lightOnly: true,
    async run(page) {
      await openWindow(page);
      // A capture belongs to the focused step.
      await page.getByTestId(`review.step.${REFUNDS}.pass`).focus();
      await page.getByTestId('review.window.capture').click();
      const badge = page.getByTestId(`review.step.${REFUNDS}.capture`);
      await badge.filter({ hasText: 'console 2 · network 3' }).waitFor();
      await badge.getByRole('button').first().click();
      await page.getByTestId('review.capture.tab.network').click();
      await page.getByTestId('review.capture.viewer').getByText('googletagmanager').first().waitFor();
      await settle(page);
    },
  }),

  // Findings (review/findings.md): the File a finding dialog on the refunds step, after a capture, so it lists the
  // step's capture among what the finding keeps.
  framed(['review.finding.file'], {
    name: 'review-finding',
    scenario: 'review',
    lightOnly: true,
    async run(page) {
      await openWindow(page);
      await page.getByTestId(`review.step.${REFUNDS}.pass`).focus();
      await page.getByTestId('review.window.capture').click();
      await page.getByTestId(`review.step.${REFUNDS}.capture`).waitFor();
      await page.getByTestId(`review.step.${REFUNDS}.finding`).click();
      await page.getByTestId('review.finding.file').waitFor();
      await page
        .getByTestId('review.finding.file.titleInput')
        .fill('Refunding two orders at once fails with a 500');
      await page
        .getByTestId('review.finding.file.description')
        .fill('Selected two paid orders and chose Refund. Expected both refunded; the page showed an error.');
      await page.getByTestId('review.finding.file.bundled').waitFor();
      await settle(page);
    },
  }),
];
