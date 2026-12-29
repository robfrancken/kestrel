import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';

import type { ElectronApplication } from '@playwright/test';
import { brand } from '@suite/brand';
import { formatDeepLink } from '@suite/contracts';

import { expect } from '../fixtures/app';
import { pagesFor } from '../pages';
import { recordClipboard, stubFileDialogs, userFolder } from './helpers';
import {
  body,
  bodyText,
  HEAD_128,
  posted,
  seedProject,
  sha,
  SHOP,
  signIn,
  test,
  writes,
} from './review-github';

// Review Phase 2 plan PR 13 (design §5.3): one case per requirement REVIEW-8 to REVIEW-17, against the fake GitHub (see
// review-github.ts for what it seeds). Written in the feature branch and run by the daily dev run.
//  8. #131 signed off at 5c4d3e2, then pushed to 9b8e7d1: the banner counts the commits and the step to re-test, Update
//     carries six results and marks the refunds step, and the second sign-off names what it carried;
//  9. #128 signed off against main, then retargeted to release/1.x: Approve waits for Update, the gate says stale, and
//     Withdraw posts one failing QA check run, which the gate then reads as changes requested;
// 10. the watcher notifies new commits and a new base on a tested pull request, with a deep link, and writes nothing;
// 11. screenshots pasted and dropped on steps, an SVG named .png refused, and the sign-off counting them, uploading none;
// 12. the viewer, Delete, and Export evidence… into a chosen folder, the PNG's text chunk stripped;
// 13. preflight on acme/shop, whose main requires neither the check nor a review, and on ana's own #134;
// 14. #134's checkboxes as steps under From the pull request, posted with that label, its description never edited;
// 15. the gate's states through review.approvals.forCommit, an Approve that makes #128 approved, Deploy this…, and the
//     review.approvalFor link's dialog;
// 16. Home's Pull requests to test, whose row opens the panel;
// 17. Copy link, the "test" verb, the review.testPullRequest link (nothing posted), and a link to a host without an
//     account (review focus 7: sign in asked, no egress, nothing written).

test.describe.configure({ timeout: 180_000 });

const scheme = brand.executableName;
const URL_TARGET = 'https://staging.acme.example/';
const TESTED_131 = sha('5c4d3e2');
const HEAD_131 = sha('9b8e7d1');
const CHECK_RUNS = /^\/repos\/acme\/shop\/check-runs$/;
const REVIEWS_131 = /^\/repos\/acme\/shop\/pulls\/131\/reviews$/;
const COMMENTS = /^\/repos\/acme\/shop\/issues(?:\/\d+)?\/comments(?:\/\d+)?$/;
const REFUNDS = 'refunds';
const SIGN_IN = 'sign-in-as-the-seeded-admin';

/** Hands the running app a link as the OS does on macOS (`open-url`); main makes it an OpenRequest on every OS. */
async function openLink(app: ElectronApplication, url: string): Promise<void> {
  await app.evaluate(({ app: electronApp }, link) => {
    electronApp.emit('open-url', { preventDefault: () => undefined }, link);
  }, url);
}

const link = (commandId: string, payload: unknown, project: string | null = null): string =>
  formatDeepLink({ commandId, project, env: null, payload }, scheme);

/** One PNG chunk: length, type, data and its CRC. */
function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, crc]);
}

/** A real 64 × 40 RGB PNG, with a tEXt chunk holding `text` when given, as a camera or an editor might add. */
function png(text?: string): Buffer {
  const width = 64;
  const height = 40;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) rows.set([x * 4, y * 6, 160], y * (width * 3 + 1) + 1 + x * 3);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    ...(text === undefined ? [] : [chunk('tEXt', Buffer.from(`Comment\0${text}`, 'latin1'))]),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

test(
  'after new commits, Update carries what still holds and marks the step they touched',
  { tag: ['@REVIEW-8'] },
  async ({ page, core, github }) => {
    const review = pagesFor(page).review;
    await signIn(core);
    // #131 back at the commit ana approved, so this session tests it there.
    github.push('shop', 131, TESTED_131);
    await review.show();
    await review.chooseRepository('acme/shop');
    await review.open(131);
    await review.start();
    await review.testAtUrl(URL_TARGET);
    await review.markAll('pass');
    await review.finish();
    await review.postAll();
    await review.closeFinish();

    // The fake's compare for 5c4d3e2...9b8e7d1: two commits, touching app/Refunds/Totals.php and app/Tax/Vat.php.
    github.push('shop', 131, HEAD_131);
    await review.refresh();
    const banner = page.getByTestId('review.banner.compare');
    await expect(banner).toContainText('2 new commits since you tested 5c4d3e2, now at 9b8e7d1');
    await expect(banner).toContainText('1 step to re-test');
    await review.update();
    await expect(page.getByTestId(`review.step.${REFUNDS}.retest`)).toHaveText('To re-test');
    await expect(page.getByTestId(`review.step.${REFUNDS}.previous`)).toHaveText('Was Pass at 5c4d3e2');
    await expect(page.getByTestId(`review.step.${SIGN_IN}.carried`)).toHaveText('Carried from 5c4d3e2');
    await expect(page.getByTestId('review.session.tested')).toContainText('9b8e7d1');

    await review.mark(REFUNDS, 'pass');
    await expect(page.getByTestId(`review.step.${REFUNDS}.retest`)).toBeHidden();
    await review.finish();
    await review.postAll();
    // Each head's first attempt is refused by the fake, and Retry the rest posts it again.
    const runs = posted(github, 'POST', CHECK_RUNS);
    expect([...new Set(runs.map((run) => body(run)['head_sha']))]).toEqual([TESTED_131, HEAD_131]);
    expect(bodyText(runs.at(-1))).toContain('carried from 5c4d3e2');
    expect(body(posted(github, 'POST', REVIEWS_131)[1])).toMatchObject({
      event: 'APPROVE',
      commit_id: HEAD_131,
    });
  },
);

test(
  'a retarget blocks Approve, the gate calls the sign-off stale, and Withdraw posts one failing check run',
  { tag: ['@REVIEW-9'] },
  async ({ page, core, github }) => {
    const review = pagesFor(page).review;
    await signIn(core);
    await review.show();
    await review.chooseRepository('acme/shop');
    await review.open(128);
    await review.start();
    await review.testAtUrl(URL_TARGET);
    await review.markAll('pass');
    await review.finish();
    await review.postAndWait();
    await review.closeFinish();
    expect((await core.review.approvals.forCommit({ repository: SHOP, sha: HEAD_128 })).state).toBe(
      'approved',
    );

    github.retarget('shop', 128, 'release/1.x');
    await review.refresh();
    await expect(page.getByTestId('review.banner.baseChanged')).toContainText('now targets release/1.x');
    const stale = await core.review.approvals.forCommit({ repository: SHOP, sha: HEAD_128 });
    expect(stale).toMatchObject({ state: 'stale', reason: 'baseChanged' });

    await review.finish();
    await expect(review.verdict('approve')).toBeDisabled();
    await expect(review.warning('baseChanged')).toBeVisible();
    await review.closeFinish();

    const before = posted(github, 'POST', CHECK_RUNS).length;
    await review.withdraw();
    const runs = posted(github, 'POST', CHECK_RUNS);
    expect(runs).toHaveLength(before + 1);
    expect(body(runs.at(-1))).toMatchObject({
      name: 'QA',
      head_sha: HEAD_128,
      status: 'completed',
      conclusion: 'failure',
    });
    expect((await core.review.approvals.forCommit({ repository: SHOP, sha: HEAD_128 })).state).toBe(
      'changesRequested',
    );
  },
);

test(
  'the watcher notifies new commits and a new base on a tested pull request, and writes nothing',
  { tag: ['@REVIEW-10'] },
  async ({ page, core, github }) => {
    const review = pagesFor(page).review;
    await signIn(core);
    await review.show();
    await review.chooseRepository('acme/shop');
    await review.open(128);
    await review.start();
    await review.testAtUrl(URL_TARGET);
    await review.markAll('pass');
    await review.finish();
    await review.postAndWait();
    await review.closeFinish();
    const written = writes(github).length;

    github.push('shop', 128, sha('9b8e7d2'));
    github.retarget('shop', 128, 'release/1.x');
    // The watcher's first tick is a minute after the core starts (watch.ts), then every review.refreshMinutes. A title
    // names the repository too (071ea11f3).
    const titles = async (): Promise<string[]> =>
      (await core.notifications.list())
        .filter((n) => n.applet === 'review')
        .map((n) => n.title)
        .sort();
    await expect
      .poll(titles, { timeout: 150_000, intervals: [2_000] })
      .toEqual([
        'acme/shop#128 Add bulk refunds has new commits',
        'acme/shop#128 Add bulk refunds now targets release/1.x',
      ]);
    const notes = (await core.notifications.list()).filter((n) => n.applet === 'review');
    expect(notes.find((n) => n.title.endsWith('now targets release/1.x'))?.body).toBe(
      'You signed it off for main.',
    );
    for (const note of notes) {
      expect(note.level).toBe('info');
      expect(note.link).toMatch(new RegExp(`^${scheme}://review/testPullRequest\\?`));
    }
    expect(writes(github)).toHaveLength(written);
  },
);

test(
  'screenshots pasted and dropped on steps are kept, an SVG is refused, and the sign-off counts them',
  { tag: ['@REVIEW-11'] },
  async ({ page, core, github }) => {
    const review = pagesFor(page).review;
    await signIn(core);
    await review.show();
    await review.chooseRepository('acme/shop');
    await review.open(128);
    await review.start();
    await review.testAtUrl(URL_TARGET);

    await review.sendScreenshot(REFUNDS, 'paste', { name: 'refund.png', type: 'image/png', bytes: png() });
    await expect(review.screenshots(REFUNDS)).toHaveCount(1);
    await expect(review.screenshots(REFUNDS).locator('img')).toHaveAttribute('src', /^blob:/);
    await review.sendScreenshot(SIGN_IN, 'drop', { name: 'admin.png', type: 'image/png', bytes: png() });
    await expect(review.screenshots(SIGN_IN)).toHaveCount(1);
    // The type comes from the bytes, never the name or what the browser claims.
    await review.sendScreenshot(REFUNDS, 'paste', {
      name: 'drawing.png',
      type: 'image/png',
      bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
    });
    await expect(page.getByText('Only PNG, JPEG and WebP screenshots can be kept')).toBeVisible();
    await expect(review.screenshots(REFUNDS)).toHaveCount(1);

    await review.markAll('pass');
    await review.finish();
    await review.postAndWait();
    const comment = posted(github, 'POST', COMMENTS)[0];
    expect(bodyText(comment)).toContain('1 screenshot kept by');
    // Screenshots stay on this computer: nothing posted carries an image.
    for (const request of writes(github)) expect(bodyText(request)).not.toMatch(/iVBORw0KGgo|data:image/);
  },
);

test(
  'the viewer shows and deletes a screenshot, and Export evidence… writes the rest to the chosen folder',
  { tag: ['@REVIEW-12'] },
  async ({ app, page, core }) => {
    const review = pagesFor(page).review;
    await signIn(core);
    await review.show();
    await review.chooseRepository('acme/shop');
    await review.open(128);
    await review.start();
    await review.sendScreenshot(REFUNDS, 'paste', {
      name: 'refund.png',
      type: 'image/png',
      bytes: png('GPS 51.5 N 0.12 W'),
    });
    await review.sendScreenshot(REFUNDS, 'paste', { name: 'second.png', type: 'image/png', bytes: png() });
    await expect(review.screenshots(REFUNDS)).toHaveCount(2);

    await review.screenshots(REFUNDS).last().click();
    const viewer = page.getByTestId('review.evidence.viewer');
    await expect(viewer).toBeVisible();
    await expect(page.getByTestId('review.evidence.caption')).toContainText('2 of 2');
    await expect(page.getByTestId('review.evidence.image')).toHaveAttribute('src', /^blob:/);
    await page.getByTestId('review.evidence.remove').click();
    await pagesFor(page).confirm.confirm();
    await expect(review.screenshots(REFUNDS)).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(viewer).toBeHidden();

    const folder = path.join(userFolder(), 'evidence');
    mkdirSync(folder);
    await stubFileDialogs(app, { directory: folder });
    await review.exportEvidence();
    const exported = path.join(folder, 'acme-shop-128-3f2a1c0');
    await expect(page.getByText(`Exported the evidence to ${exported}`)).toBeVisible();
    expect(readdirSync(exported).sort()).toEqual(['01-refunds.png', 'report.md']);
    const image = readFileSync(path.join(exported, '01-refunds.png'));
    expect(image.subarray(0, 8)).toEqual(png().subarray(0, 8));
    expect(image.includes(Buffer.from('GPS 51.5'))).toBe(false);
    expect(readFileSync(path.join(exported, 'report.md'), 'utf8')).toContain('01-refunds.png');
  },
);

test(
  'preflight warns that acme/shop’s main requires nothing, and that #134 is your own',
  { tag: ['@REVIEW-13'] },
  async ({ page, core, github }) => {
    const review = pagesFor(page).review;
    await signIn(core);
    await review.show();
    await review.chooseRepository('acme/shop');
    await review.open(128);
    await expect(page.getByTestId('review.preflight.advisoryOnly')).toContainText(
      'acme/shop doesn’t require the QA check on main: your sign-off is a record only.',
    );
    await expect(page.getByTestId('review.preflight.reviewsNotRequired')).toContainText(
      'main doesn’t require an approving review.',
    );
    await review.open(134);
    await expect(page.getByTestId('review.preflight.ownPullRequest')).toBeVisible();
    // Preflight only reads; ana isn't an admin of the fake's acme/shop, so no ruleset is offered.
    await expect(page.getByTestId('review.preflight.rules')).toHaveCount(0);
    expect(writes(github)).toEqual([]);
  },
);

test(
  "#134's checkboxes become steps under From the pull request, posted with that label",
  { tag: ['@REVIEW-14'] },
  async ({ page, core, github }) => {
    const review = pagesFor(page).review;
    await signIn(core);
    await review.show();
    await review.chooseRepository('acme/shop');
    await review.open(134);
    await expect(page.getByTestId('review.checklist.pullSteps')).toHaveAttribute('data-state', 'checked');
    // The offer is its own card beside the start card since the v2 session page (board AirSession).
    const offer = page.getByTestId('review.session.pullSteps');
    await expect(offer).toContainText('2 checkboxes in its description');
    await expect(offer).toContainText('Add as steps');
    await review.start();
    await expect(page.getByTestId('review.checklist.fromPull')).toHaveText('From the pull request');
    await expect(review.step('pr-out-of-stock-products-say-back-soon')).toBeVisible();
    await expect(review.step('pr-the-badge-reads-well-on-a-phone')).toBeVisible();
    // The template's example inside an HTML comment isn't a step.
    await expect(page.locator('[data-testid^="review.step.pr-template-example"]')).toHaveCount(0);

    await review.markAll('pass');
    await review.finish();
    await expect(review.verdict('comment')).toHaveAttribute('aria-checked', 'true');
    await review.postAndWait();
    const comment = posted(github, 'POST', COMMENTS)[0];
    expect(bodyText(comment)).toContain('Out-of-stock products say Back soon · *From the pull request*');
    expect(posted(github, 'PATCH', /^\/repos\/acme\/shop\/pulls\/134$/)).toEqual([]);
  },
);

test(
  'the gate answers every state, an Approve makes #128 approved, and the approval link shows it',
  { tag: ['@REVIEW-15'] },
  async ({ app, page, core, github, pick }) => {
    const review = pagesFor(page).review;
    await signIn(core);
    const states = await Promise.all(
      [sha('e1e2e3f'), HEAD_131, HEAD_128, sha('7e7e7e0'), sha('d0d1d2d')].map((commit) =>
        core.review.approvals.forCommit({ repository: SHOP, sha: commit }),
      ),
    );
    expect(states.map((status) => status.state)).toEqual(['approved', 'stale', 'pending', 'stale', 'none']);
    expect(states[0]?.approvedBy?.login).toBe('ana');
    expect(states[1]?.reason).toBe('headMoved');
    expect(states[3]?.reason).toBe('intermediateCommit');
    const elsewhere = await core.review.approvals.forCommit({
      repository: { host: 'ghe.acme.dev', owner: 'acme', name: 'shop' },
      sha: HEAD_128,
    });
    expect(elsewhere).toMatchObject({ state: 'unknown', reason: 'notSignedIn' });

    const projectId = await seedProject(core, pick);
    await page.getByTestId('projects.picker.trigger').click();
    await page.getByTestId(`projects.picker.project.${projectId}`).click();
    await review.show();
    await review.open(128);
    await review.start();
    await review.markAll('pass');
    await review.finish();
    await review.postAndWait();
    const approved = await core.review.approvals.forCommit({ projectId, sha: HEAD_128 });
    expect(approved).toMatchObject({ state: 'approved', approvedBy: { login: 'ana' } });
    await expect(page.getByTestId('review.finish.deploy')).toHaveText(/Deploy 3f2a1c0/);
    await page.getByTestId('review.finish.deploy').click();
    await expect(page.getByTestId('deploy.workbench')).toBeVisible();
    // The Project's environment has no Server here, so the sheet may not open; when it does, it deploys nothing.
    const sheet = page.getByTestId('deploy.sheet');
    if (await sheet.isVisible()) {
      await expect(page.getByTestId('deploy.sheet.ref')).toHaveValue(new RegExp(`^${HEAD_128.slice(0, 7)}`));
      await page.getByTestId('deploy.sheet.cancel').click();
      await expect(sheet).toBeHidden();
    }

    const written = writes(github).length;
    await openLink(app, link('review.approvalFor', { sha: HEAD_128 }, 'shop'));
    const { links } = pagesFor(page);
    await expect(links.message).toContainText('whether 3f2a1c0 was signed off');
    await links.open();
    await expect(page.getByTestId('review.approval.state')).toHaveAttribute('data-state', 'approved');
    await expect(page.getByTestId('review.approval.pull')).toContainText('#128 Add bulk refunds');
    await expect(page.getByTestId('review.approval.approver')).toContainText('@ana');
    await page.getByTestId('review.approval.close').click();
    await expect(page.getByTestId('review.approval.dialog')).toBeHidden();
    expect(writes(github)).toHaveLength(written);
  },
);

test(
  "Home's review row says how many pull requests wait for you to test, and opens the applet without starting a session",
  { tag: ['@REVIEW-16'] },
  async ({ page, core, github, pick }) => {
    const { home, review } = pagesFor(page);
    await signIn(core);
    const projectId = await seedProject(core, pick);
    await home.show();
    await home.useProject(projectId);
    // The row's chip is short since the shell polish pass (#1004): "1 waiting for you", "3 waiting for you".
    await expect(home.toolState('review')).toHaveText(/^\d+ waiting for you$/);
    await home.tool('review').click();
    await expect(home.root).toHaveCount(0);
    await expect(review.view).toBeVisible();
    expect(writes(github)).toEqual([]);
  },
);

test(
  'Copy link, the test verb and a review.testPullRequest link open the pull request, and post nothing',
  { tag: ['@REVIEW-17'] },
  async ({ app, page, core, github, pick }) => {
    const { review, shell, links } = pagesFor(page);
    await signIn(core);
    const projectId = await seedProject(core, pick);
    await page.getByTestId('projects.picker.trigger').click();
    await page.getByTestId(`projects.picker.project.${projectId}`).click();
    await review.show();
    await review.open(128);
    // Copy link writes from the renderer (navigator.clipboard): main's clipboardText hook only sees what main copies.
    const clipboard = await recordClipboard(page);
    const copiedLast = async (): Promise<string> => (await clipboard()).at(-1) ?? '';
    await page.getByTestId('review.session.header.more').click();
    await page.getByTestId('review.session.copyLink').click();
    await expect.poll(copiedLast).toMatch(new RegExp(`^${scheme}://review/testPullRequest\\?`));
    const copied = await copiedLast();
    expect(copied).toContain('project=shop');

    await review.open(131);
    await shell.openPalette();
    await shell.paletteInput.fill('test feature/refunds');
    await expect(page.getByTestId('shell.palette.verb.review.test')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(review.header).toContainText('#128');

    await review.open(131);
    await openLink(app, copied);
    await expect(links.root).toBeVisible();
    await expect(review.header).toContainText('#131');
    await links.open();
    await expect(review.header).toContainText('#128');
    await expect(page.getByTestId('review.session.startCard')).toBeVisible();

    // Review focus 7: a host with no account asks to sign in, reaches no host and writes nothing.
    await openLink(app, link('review.testPullRequest', { pr: 'https://ghe.acme.dev/acme/shop/pull/5' }));
    await links.open();
    await expect(page.getByTestId('review.empty.signedOut')).toBeVisible();
    await expect(page.getByTestId('accounts.signIn.dialog')).toHaveCount(0);
    expect((await core.egress.ledger()).filter((row) => row.host === 'ghe.acme.dev')).toEqual([]);
    expect(writes(github)).toEqual([]);
  },
);
