import { expect } from '../fixtures/app';
import { pagesFor } from '../pages';
import { body, HEAD_128, posted, seedProject, sha, signIn, test } from './review-github';

// Review design §5.2, e2e for WP 14.6: the built app with SUITE_TEST=1 signs in to the fake GitHub (test/fake-github,
// a loopback server started per test before the app, whose address the core reads from SUITE_TEST_GITHUB_URL). The
// fake seeds acme/shop with #128 (review requested, head 3f2a1c0), #131 from a fork, #132 a draft and #134 by the
// signed-in user ana, plus bob's summary comment on #128. Signing in goes through the core's device flow (the dialog
// is WP 14.5's): the fake approves it on the first poll.
//  1. the device flow's account shows in Settings → Network as an allowed loopback rule, and after sign-out as not
//     allowed;
//  2. Review requested, #128, test at a URL, every step passed, Approve: one APPROVE review on the head, one
//     completed QA check run with conclusion success on it, and one comment with the marker (bob's untouched);
//  3. signing off again with Request changes updates that comment and posts a second, failing check run;
//  4. on ana's own #134 only Comment only is offered;
//  5. a head the fake moves mid-session blocks Post until it is acknowledged (Post for 3f2a1c0 anyway);
//  6. a token account posts a commit status, never a check run;
//  7. with the shop Project active, the sign-off is on its timeline.

const MARKER = '<!-- suite:review-summary -->';

const REVIEWS_128 = /^\/repos\/acme\/shop\/pulls\/128\/reviews$/;
const CHECK_RUNS = /^\/repos\/acme\/shop\/check-runs$/;
const STATUSES = /^\/repos\/acme\/shop\/statuses\//;
const COMMENTS_128 = /^\/repos\/acme\/shop\/issues\/128\/comments$/;
const COMMENT_EDITS = /^\/repos\/acme\/shop\/issues\/comments\/\d+$/;

test(
  'signing in allows the fake host in Settings → Network; signing out takes it away',
  { tag: ['@REVIEW-2'] },
  async ({ page, core, github }) => {
    const p = pagesFor(page);
    const accountId = await signIn(core);
    const host = new URL(github.url).host;
    // The fake listens on loopback, which the gate always allows (only listed, in the test-only `listed` mode), so its
    // rows say Allowed either way. What signing in adds, and signing out takes away, is the account's own row, named
    // after it. The sign-in's own requests are another row of the same host, under the finished flow.
    const account = p.network.rows
      .filter({ has: page.getByTestId('network.row.host').getByText(host, { exact: true }) })
      .filter({ has: page.getByTestId('network.row.owner').getByText(/\(ana\) sign-in$/) });
    // A request made under the account, so its row exists whatever Home has read yet.
    await core.review.pulls.toTest();
    await p.network.open(p.settings);
    await expect(account).toHaveCount(1);
    await expect(account.getByTestId('network.row.status')).toHaveText('Allowed');

    await core.accounts.remove({ accountId });
    await p.network.refresh();
    await expect(account).toHaveCount(0);
  },
);

test(
  'approves #128 at a URL: one review, one QA check run and one marked comment',
  { tag: ['@REVIEW-1', '@REVIEW-3', '@REVIEW-4', '@REVIEW-5', '@REVIEW-6', '@REVIEW-7'] },
  async ({ page, core, github }) => {
    const review = pagesFor(page).review;
    await signIn(core);
    await review.show();
    await review.chooseRepository('acme/shop');
    await review.filter('reviewRequested');
    await expect(review.item(134)).toHaveCount(0);
    await review.open(128);
    await review.start();
    await review.testAtUrl('https://staging.acme.example/');
    await review.markAll('pass');
    await review.finish();
    await expect(review.verdict('approve')).toHaveAttribute('aria-checked', 'true');
    await review.postAndWait();
    await expect(review.result).toContainText('Approve');

    const reviews = posted(github, 'POST', REVIEWS_128);
    expect(reviews).toHaveLength(1);
    expect(body(reviews[0])).toMatchObject({ event: 'APPROVE', commit_id: HEAD_128 });
    const runs = posted(github, 'POST', CHECK_RUNS);
    expect(runs).toHaveLength(1);
    expect(body(runs[0])).toMatchObject({
      name: 'QA',
      head_sha: HEAD_128,
      status: 'completed',
      conclusion: 'success',
    });
    const comments = posted(github, 'POST', COMMENTS_128);
    expect(comments).toHaveLength(1);
    expect(String(body(comments[0])['body'])).toContain(MARKER);
    // bob's summary comment carries the marker too, but it isn't ana's: it is never edited.
    expect(posted(github, 'PATCH', COMMENT_EDITS)).toHaveLength(0);
  },
);

test(
  'signing off again with Request changes updates the comment and fails a second check run',
  { tag: ['@REVIEW-6', '@REVIEW-7'] },
  async ({ page, core, github }) => {
    const review = pagesFor(page).review;
    await signIn(core);
    await review.show();
    await review.chooseRepository('acme/shop');
    await review.open(128);
    await review.start();
    await review.testAtUrl('https://staging.acme.example/');
    await review.markAll('pass');
    await review.finish();
    await review.postAndWait();
    await review.closeFinish();

    await review.mark('refunds', 'fail');
    await review.finish();
    await expect(review.verdict('approve')).toBeDisabled();
    await expect(review.verdict('requestChanges')).toHaveAttribute('aria-checked', 'true');
    await review.postAndWait();
    await expect(review.result).toContainText('Request changes');

    expect(posted(github, 'POST', COMMENTS_128)).toHaveLength(1);
    const edits = posted(github, 'PATCH', COMMENT_EDITS);
    expect(edits).toHaveLength(1);
    expect(String(body(edits[0])['body'])).toContain(MARKER);
    const runs = posted(github, 'POST', CHECK_RUNS);
    expect(runs.map((run) => body(run)['conclusion'])).toEqual(['success', 'failure']);
    expect(body(posted(github, 'POST', REVIEWS_128)[1])).toMatchObject({ event: 'REQUEST_CHANGES' });
  },
);

test(
  'offers only Comment only on your own pull request',
  { tag: ['@REVIEW-4', '@REVIEW-7'] },
  async ({ page, core, github }) => {
    const review = pagesFor(page).review;
    await signIn(core);
    await review.show();
    await review.chooseRepository('acme/shop');
    await review.filter('mine');
    await review.open(134);
    await review.start();
    await review.markAll('pass');
    await review.finish();
    await expect(review.verdict('approve')).toBeDisabled();
    await expect(review.verdict('requestChanges')).toBeDisabled();
    await expect(review.verdict('comment')).toHaveAttribute('aria-checked', 'true');
    await expect(review.warning('ownPullRequest')).toBeVisible();
    await review.postAndWait();
    expect(body(posted(github, 'POST', /^\/repos\/acme\/shop\/pulls\/134\/reviews$/)[0])).toMatchObject({
      event: 'COMMENT',
    });
  },
);

test(
  'a head moved mid-session blocks Post until it is acknowledged',
  { tag: ['@REVIEW-5'] },
  async ({ page, core, github }) => {
    const review = pagesFor(page).review;
    await signIn(core);
    await review.show();
    await review.chooseRepository('acme/shop');
    await review.open(128);
    await review.start();
    await review.markAll('pass');
    github.push('shop', 128, sha('9b8e7d2'));
    await review.refresh();
    await expect(page.getByTestId('review.banner.headMoved')).toContainText('9b8e7d2');
    await review.finish();
    await expect(review.warning('headMoved')).toBeVisible();
    await expect(review.post).toHaveText('Post for 3f2a1c0 anyway');
    await review.postAndWait();
    // Posted on the commit that was tested, so GitHub shows it as outdated.
    expect(body(posted(github, 'POST', REVIEWS_128)[0])).toMatchObject({ commit_id: HEAD_128 });
  },
);

test(
  'a token account posts a commit status, not a check run',
  { tag: ['@REVIEW-2', '@REVIEW-7'] },
  async ({ page, core, github }) => {
    const review = pagesFor(page).review;
    await core.accounts.addToken({ kind: 'github', token: 'ghp_e2e_review' });
    await review.show();
    await review.chooseRepository('acme/shop');
    await review.open(128);
    await review.start();
    await review.markAll('pass');
    await review.finish();
    await expect(review.warning('tokenNoChecks')).toBeVisible();
    await page.getByTestId('review.finish.preview.record').click();
    await expect(page.getByTestId('review.finish.preview.record')).toHaveText('Status');
    await review.postAndWait();
    expect(posted(github, 'POST', CHECK_RUNS)).toHaveLength(0);
    const statuses = posted(github, 'POST', STATUSES);
    expect(statuses).toHaveLength(1);
    expect(statuses[0]?.path).toBe(`/repos/acme/shop/statuses/${HEAD_128}`);
    expect(body(statuses[0])).toMatchObject({ context: 'QA', state: 'success' });
  },
);

test(
  'with the shop Project active, the sign-off is on its timeline',
  { tag: ['@REVIEW-3'] },
  async ({ page, core, pick }) => {
    const review = pagesFor(page).review;
    await signIn(core);
    const projectId = await seedProject(core, pick);
    await page.getByTestId('projects.picker.trigger').click();
    await page.getByTestId(`projects.picker.project.${projectId}`).click();
    await review.show();
    await expect(review.status).toContainText('acme/shop');
    await review.open(128);
    await review.start();
    await review.markAll('pass');
    await review.finish();
    await review.postAndWait();

    await expect
      .poll(async () => (await core.timeline.list({ projectId, filter: { applet: 'review' } })).events.length)
      .toBe(1);
    const { events } = await core.timeline.list({ projectId, filter: { applet: 'review' } });
    expect(events[0]).toMatchObject({
      kind: 'reviewSignOff',
      outcome: 'ok',
      targetRef: 'acme/shop#128@3f2a1c0',
    });
  },
);
