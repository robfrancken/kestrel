import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

import type { ElectronApplication, Page } from '@playwright/test';
import type { RepoRef } from '@suite/contracts';
import { FAKE_GITLAB_CLIENT_ID, startFakeGitLab, type FakeGitLab } from '@suite/fake-gitlab';
import type { CoreClient } from '@suite/rpc';

import { expect } from '../fixtures/app';
import { pagesFor } from '../pages';
import { posted, sha, SHOP, signIn, test as github, writes } from './review-github';

// Review Phase 3 plan PR 13: one case per requirement REVIEW-18 to REVIEW-23, against the fake GitHub (review-github.ts),
// the fake GitLab (test/fake-gitlab) and the hostile fixture site (apps/desktop/test/fixtures/hostile-site, served here
// on loopback). Written in the feature branch and run by the daily dev run.
// 18. #128 tested at the fixture site, opened in a review window: `file:` and the app's pages never load, the database
//     and metadata ports are refused and listed as blocked in the strip, and a capture keeps the refused request;
// 19. an exploratory session on #128: a note, the wrap-up previewed exactly as posted, and one comment is all the fake
//     GitHub receives (no review, check run, status or approval);
// 20. in design mode, a mock-up overlaid on the review window (main's overlay window shows it), nudged, blended by
//     Difference over a capture of the site, hidden in place with `O` and shown again, and removed;
// 21. a product-mode Approve of #128: the QA step was left out, so the dialog warns and no check run or status is posted;
// 22. GitLab: signed in through the fake's device grant, !12 approved: the fake receives an approve with the tested
//     sha, one note and one commit status;
// 23. the gate across a range: from c0c0c0c, #120 approved, and a direct push makes the range pending, never approved.

const HOSTILE_DIR = path.resolve(__dirname, '../../apps/desktop/test/fixtures/hostile-site');
const STOREFRONT: RepoRef = { host: 'gitlab.com', owner: 'acme/web', name: 'storefront' };
const SIGN_IN = 'sign-in-as-the-seeded-admin';

/** A static server on loopback for the hostile fixture page: index.html and hostile.js, nothing else. */
async function serveHostile(): Promise<{ origin: string; close(): Promise<void> }> {
  const files: Record<string, [string, string]> = {
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/index.html': ['index.html', 'text/html; charset=utf-8'],
    '/hostile.js': ['hostile.js', 'text/javascript; charset=utf-8'],
  };
  const server: Server = createServer((req, res) => {
    const found = files[new URL(req.url ?? '/', 'http://localhost').pathname];
    if (!found) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': found[1] }).end(readFileSync(path.join(HOSTILE_DIR, found[0])));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

const test = github.extend<{ gitlab: FakeGitLab; hostile: { origin: string } }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring pattern.
  gitlab: async ({}, use) => {
    const fake = await startFakeGitLab();
    process.env['SUITE_TEST_GITLAB_URL'] = fake.url;
    try {
      await use(fake);
    } finally {
      delete process.env['SUITE_TEST_GITLAB_URL'];
      await fake.close();
    }
  },
  // The fakes must be listening, and their addresses in the environment, before the app launches.
  dataDir: async ({ gitlab, dataDir }, use) => {
    void gitlab;
    await use(dataDir);
  },
  // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring pattern.
  hostile: async ({}, use) => {
    const site = await serveHostile();
    try {
      await use({ origin: site.origin });
    } finally {
      await site.close();
    }
  },
});

test.describe.configure({ timeout: 180_000 });

/** The review window's site view: a page of the app whose address is on `origin`. */
async function sitePage(app: ElectronApplication, origin: string): Promise<Page> {
  const find = (): Page | undefined =>
    app
      .context()
      .pages()
      .find((page) => page.url().startsWith(origin));
  await expect.poll(() => find() !== undefined, { timeout: 20_000 }).toBe(true);
  return find()!;
}

/** Signs in to the fake GitLab through its device grant (approved on the first poll for this client ID). */
async function signInToGitLab(core: CoreClient): Promise<string> {
  const done = new Promise<string>((resolve, reject) => {
    const off = core.on('accounts.signIn.changed', (change) => {
      if (change.state === 'waiting' || change.state === 'slowDown') return;
      off();
      if (change.state === 'done' && change.accountId) resolve(change.accountId);
      else reject(new Error(`The GitLab sign-in ended ${change.state}`));
    });
  });
  await core.accounts.signIn.start({ kind: 'gitlab', clientId: FAKE_GITLAB_CLIENT_ID });
  return done;
}

/** #128 open, a session started (in `mode`, when given), and the fixture site as its target. */
async function testAtFixture(page: Page, core: CoreClient, origin: string, mode?: 'design'): Promise<void> {
  const review = pagesFor(page).review;
  await signIn(core);
  await review.show();
  await review.chooseRepository('acme/shop');
  await review.open(128);
  if (mode) await review.mode(mode);
  await review.start();
  // The page's links to the app's page, the dev server and another site, by query.
  await review.testAtUrl(`${origin}/index.html?other=http://127.0.0.1:1/&dev=http://localhost:5173/`);
}

/** A real 1 × 1 PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

test(
  'the review window shows only the site: no file: or app pages, refused ports listed, and a capture keeps them',
  { tag: ['@REVIEW-18'] },
  async ({ app, page, core, hostile }) => {
    const review = pagesFor(page).review;
    await testAtFixture(page, core, hostile.origin);
    await review.openWindow();
    const site = await sitePage(app, hostile.origin);
    const results = site.getByTestId('hostile-results');
    for (const button of ['hostile-mysql', 'hostile-metadata']) {
      await site.getByTestId(button).click();
      await expect(results).toContainText(new RegExp(`${button}: refused`));
    }
    await site.getByTestId('hostile-popup').click();
    await expect(results).toContainText('hostile-popup: denied');
    // The camera is left out on macOS: getUserMedia waits on the OS camera prompt before Electron asks the app, as in
    // apps/desktop/test/security.smoke.e2e.ts.
    const asks =
      process.platform === 'darwin' ? ['hostile-clipboard'] : ['hostile-camera', 'hostile-clipboard'];
    for (const button of asks) {
      await site.getByTestId(button).click();
      await expect(results).toContainText(new RegExp(`${button}: (denied|unavailable)`));
    }
    // The navigations, last. Main cancels each in will-frame-navigate before a request exists, and the page stays.
    // Chromium has told Playwright that a navigation was requested, though, and never says it ended, so every later
    // action or expect on this page would wait for it (dev runs of 2026-11-18). They are clicked and read in the page.
    const report = (): Promise<string> =>
      site.evaluate(() => document.querySelector('[data-testid="hostile-results"]')?.textContent ?? '');
    for (const button of ['hostile-file', 'hostile-dev', 'hostile-devtools']) {
      await site.evaluate(
        (id) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.click(),
        button,
      );
      await expect.poll(report).toContain(`${button}: stayed`);
    }
    expect(site.url().startsWith(hostile.origin)).toBe(true);

    const blocked = await review.showBlocked();
    await expect(blocked).toContainText('127.0.0.1:3306');
    await expect(blocked).toContainText('169.254.169.254:80');
    await expect(page.getByTestId('review.window.blocked.127.0.0.1:3306.service')).toBeVisible();
    // Only app windows and the review window's own: the site never got a window of its own.
    expect(
      app
        .context()
        .pages()
        .filter((p) => p.url().startsWith(hostile.origin)),
    ).toHaveLength(1);

    await review.capture(SIGN_IN);
    const viewer = await review.openCapture(SIGN_IN, 'network');
    await expect(viewer.locator('[data-blocked="true"]').first()).toBeVisible();
    await expect(viewer).toContainText('127.0.0.1:3306');
    await expect(viewer.locator('a')).toHaveCount(0);
  },
);

test(
  'an exploratory session posts one comment, previewed exactly, and nothing else',
  { tag: ['@REVIEW-19'] },
  async ({ page, core, github }) => {
    const review = pagesFor(page).review;
    await signIn(core);
    await review.show();
    await review.chooseRepository('acme/shop');
    await review.open(128);
    await review.startExploring('Explore refunds with partial payments to find rounding errors', 30);
    await page.getByTestId('review.explore.timer.toggle').click();
    await review.addNote('Refunding 0.10 twice leaves 0.01 behind', 'bug');
    const before = writes(github).length;
    const preview = await review.wrapUp('@ana the rounding is off by a cent');
    expect(preview).toContain('Refunding 0.10 twice leaves 0.01 behind');

    const made = writes(github).slice(before);
    expect(made).toHaveLength(1);
    expect(made[0]?.method).toBe('POST');
    expect(made[0]?.path).toMatch(/^\/repos\/acme\/shop\/issues\/128\/comments$/);
    expect(JSON.stringify(made[0]?.body)).toContain('@ana the rounding is off by a cent');
    expect(posted(github, 'POST', /\/pulls\/128\/reviews$/)).toEqual([]);
    expect(posted(github, 'POST', /\/check-runs$/)).toEqual([]);
    expect(posted(github, 'POST', /\/statuses\//)).toEqual([]);
  },
);

test(
  'in design mode, a mock-up is overlaid on the review window, blended by difference, hidden and removed',
  { tag: ['@REVIEW-20'] },
  async ({ app, page, core, hostile }) => {
    const review = pagesFor(page).review;
    await testAtFixture(page, core, hostile.origin, 'design');
    await review.openWindow();
    await sitePage(app, hostile.origin);
    await review.overlay({ name: 'mock-up.png', mimeType: 'image/png', buffer: PNG });
    // Main's overlay window: its own page, a data: URL, showing the image over the site.
    const overlay = (): Page | undefined =>
      app
        .context()
        .pages()
        .find((p) => p.url().startsWith('data:text/html'));
    await expect.poll(() => overlay() !== undefined, { timeout: 20_000 }).toBe(true);
    await expect(overlay()!.locator('#overlay')).toHaveAttribute('src', /^data:image\/png;base64,/);
    await page.getByTestId('review.overlay.controls').focus();
    await page.keyboard.press('Shift+ArrowRight');
    await expect(page.getByTestId('review.overlay.offset')).toHaveText('10, 0 px');
    // Difference: a separate window can't blend with the site, so the page blends with a capture of it.
    await page.getByTestId('review.overlay.difference').click();
    await expect(overlay()!.locator('body')).toHaveClass(/difference/);
    await expect(overlay()!.locator('#backdrop')).toHaveAttribute('src', /^data:image\/jpeg;base64,/, {
      timeout: 10_000,
    });
    await expect
      .poll(() =>
        overlay()!
          .locator('#overlay')
          .evaluate((img) => getComputedStyle(img).mixBlendMode),
      )
      .toBe('difference');
    // Hidden with O: the image keeps its source and place, and O shows it again.
    await page.getByTestId('review.overlay.controls').focus();
    await page.keyboard.press('o');
    await expect(overlay()!.locator('body')).toHaveClass(/hidden/);
    await expect(overlay()!.locator('#overlay')).toBeHidden();
    await expect(overlay()!.locator('#overlay')).toHaveAttribute('src', /^data:image\/png;base64,/);
    await expect(overlay()!.locator('#overlay')).toHaveAttribute('style', /translate\(10px, 0px\)/);
    await page.keyboard.press('o');
    await expect(overlay()!.locator('#overlay')).toBeVisible();
    await review.removeOverlay();
    await expect.poll(() => overlay() === undefined, { timeout: 20_000 }).toBe(true);
  },
);

test(
  'a product-mode Approve posts the review and the comment, and no check',
  { tag: ['@REVIEW-21'] },
  async ({ page, core, github }) => {
    const review = pagesFor(page).review;
    await signIn(core);
    await review.show();
    await review.chooseRepository('acme/shop');
    await review.open(128);
    await review.mode('product');
    await review.start();
    await expect(page.getByTestId('review.checklist.steps')).toContainText('Works');
    await expect(page.getByTestId('review.session.head')).toHaveCount(0);
    await review.markAll('pass');
    await review.finish();
    await expect(review.warning('partialChecklist')).toContainText('no QA check is posted');
    await review.choose('approve');
    await review.postAndWait();
    expect(posted(github, 'POST', /^\/repos\/acme\/shop\/pulls\/128\/reviews$/)).toHaveLength(1);
    expect(posted(github, 'POST', /\/check-runs$/)).toEqual([]);
    expect(posted(github, 'POST', /\/statuses\//)).toEqual([]);
  },
);

test(
  'GitLab: signed in through the device grant, an Approve of !12 posts approve, one note and one status',
  { tag: ['@REVIEW-22'] },
  async ({ page, core, gitlab }) => {
    const review = pagesFor(page).review;
    await signInToGitLab(core);
    const accounts = await core.accounts.list();
    expect(accounts).toContainEqual(
      expect.objectContaining({ kind: 'gitlab', host: 'gitlab.com', login: 'ana' }),
    );
    await review.show();
    await review.chooseRepository('gitlab.com/acme/web/storefront');
    await review.open(12);
    await expect(review.header).toContainText('!12');
    await review.start();
    await review.markAll('pass');
    await review.finish();
    await review.choose('approve');
    await review.postAndWait();

    const writesTo = (pattern: RegExp) =>
      gitlab.requests.filter(
        (r) => r.method !== 'GET' && !r.path.startsWith('/oauth/') && pattern.test(r.path),
      );
    const approvals = writesTo(/\/merge_requests\/12\/approve$/);
    expect(approvals).toHaveLength(1);
    // The session tested !12's head: the approval names that commit, so a push meanwhile makes GitLab refuse it.
    const { headSha } = await core.review.pulls.get({ repository: STOREFRONT, number: 12 });
    expect((approvals[0]?.body as { sha?: string } | undefined)?.sha).toBe(headSha);
    expect(writesTo(/\/merge_requests\/12\/notes$/)).toHaveLength(1);
    expect(writesTo(/\/statuses\/[0-9a-f]{40}$/)).toHaveLength(1);
    expect(gitlab.requests.every((r) => !r.githubHeaders)).toBe(true);
  },
);

test(
  'the gate across a range: every pull request since the live commit, and a direct push never approved',
  { tag: ['@REVIEW-23'] },
  async ({ core, github }) => {
    await signIn(core);
    const since = sha('c0c0c0c');
    const merged = await core.review.approvals.forCommit({ repository: SHOP, sha: sha('e1e2e3f'), since });
    expect(merged.state).toBe('approved');
    expect(merged.range).toMatchObject({ since, unreviewed: 0, truncated: false });
    expect(merged.range?.pulls).toEqual([expect.objectContaining({ number: 120, state: 'approved' })]);

    const pushed = await core.review.approvals.forCommit({ repository: SHOP, sha: sha('d0d1d2d'), since });
    expect(pushed).toMatchObject({ state: 'pending', reason: 'unreviewedCommits' });
    expect(pushed.range).toMatchObject({ unreviewed: 1 });
    expect(pushed.summary).toContain('1 commit from no pull request');

    // The range only reads.
    expect(writes(github)).toEqual([]);
  },
);
