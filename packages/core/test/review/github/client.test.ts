import { brand } from '@suite/brand';
import { PULL_TITLE_MAX, URL_MAX } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AccountsApi } from '#core/accounts/api';
import { ETAG_CACHE_MAX, createGitHubApi } from '#core/applets/review/github/client';
import { harness, signIn, type Harness } from '../../accounts/helpers';

// Review design §3.2 and §3.7: every Phase 1 endpoint against the fake GitHub, with 304s, paging and the errors.

let h: Harness;
afterEach(async () => h.close());

const shop = { host: 'github.com', owner: 'acme', name: 'shop' };
const repo = (name: string) => ({ ...shop, name });
const signal = () => AbortSignal.timeout(5_000);
const PROJECT_FILE = `.${brand.executableName}/project.json`;

async function app(options: Parameters<typeof harness>[0] = {}) {
  h = await harness(options);
  const id = await signIn(h);
  return { id, github: createGitHubApi(h.service) };
}

/** A pull request as GitHub lists it. */
const rawPull = (number: number, extra: Record<string, unknown> = {}) => ({
  number,
  title: `Pull request ${number}`,
  html_url: `https://github.com/acme/shop/pull/${number}`,
  user: { login: 'ana-dev' },
  head: { ref: 'feature/x', sha: 'a'.repeat(40), repo: { full_name: 'acme/shop' } },
  base: { ref: 'main', repo: { full_name: 'acme/shop' } },
  updated_at: '2026-10-21T10:00:00Z',
  ...extra,
});

describe('the GitHub client', () => {
  it('reads a repository, its open pull requests and the reviews asked of the user', async () => {
    const { id, github } = await app();
    expect(await github.repository(id, shop, signal())).toEqual({
      defaultBranch: 'main',
      canPush: true,
      admin: null,
    });
    const pulls = await github.pulls(id, shop, signal());
    expect(pulls.map((p) => [p.number, p.fork, p.draft])).toEqual([
      [128, false, false],
      [131, true, false],
      [132, false, true],
      [134, false, false],
    ]);
    expect(pulls[0]).toMatchObject({
      title: 'Add bulk refunds',
      url: 'https://github.com/acme/shop/pull/128',
      author: { login: 'ana-dev', association: 'MEMBER' },
      headRef: 'feature/refunds',
      baseRef: 'main',
    });
    expect(await github.reviewRequested(id, shop, signal())).toEqual([128, 131]);
    const detail = await github.pull(id, shop, 128, signal());
    expect(detail).toMatchObject({ number: 128, commits: 4, changedFiles: 12 });
    expect(detail.body).toContain('Refund selected');
    expect((await github.pull(id, shop, 132, signal())).body).toBe('');
  });

  it('answers a list from its cache when GitHub says nothing changed', async () => {
    const { id, github } = await app();
    const request = vi.spyOn(h.service, 'request');
    const first = await github.pulls(id, shop, signal());
    const second = await github.pulls(id, shop, signal());
    expect(second).toEqual(first);
    const statuses = await Promise.all(
      request.mock.results.map((r) => r.value as Promise<{ status: number }>),
    );
    expect(statuses.map((s) => s.status)).toEqual([200, 304]);
    expect(request.mock.calls[1]?.[1].etag).toMatch(/^W\//);
  });

  it('pages through the installations, and lists none for a token', async () => {
    const { id, github } = await app({ maxPerPage: 1 });
    expect(await github.installedRepositories(id, 'github.com', signal())).toEqual({
      items: [shop, repo('blog'), repo('limits'), repo('docs')],
      truncated: false,
    });
    expect(h.fake.requests.filter((r) => r.path === '/user/installations/1/repositories')).toHaveLength(4);
    const token = await h.service.addToken({ kind: 'github', host: 'github.com', token: 'ghp_token' });
    expect(await github.installedRepositories(token.id, 'github.com', signal())).toEqual({
      items: [],
      truncated: false,
    });
  });

  it("reads the base branch's project file, and nothing for a ref without one", async () => {
    const { id, github } = await app();
    const file = await github.file(id, shop, PROJECT_FILE, 'main', signal());
    expect(file?.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(JSON.parse(file!.text)).toMatchObject({ version: 1, review: { check: 'QA' } });
    expect(await github.file(id, shop, PROJECT_FILE, 'no-such-branch', signal())).toBeNull();
    await expect(github.file(id, shop, '../secrets', 'main', signal())).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(github.file(id, shop, PROJECT_FILE, '--upload-pack=x', signal())).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('posts a review, a check run, a status and the summary comment', async () => {
    const { id, github } = await app();
    const head = (await github.pull(id, shop, 128, signal())).headSha;
    const review = await github.createReview(
      id,
      shop,
      128,
      { commitId: head, event: 'APPROVE', body: 'Tested' },
      signal(),
    );
    expect(review.url).toMatch(/#pullrequestreview-\d+$/);
    const run = await github.createCheckRun(
      id,
      shop,
      {
        name: 'QA',
        headSha: head,
        conclusion: 'success',
        title: '7 of 7 passed',
        summary: '| Step |',
        detailsUrl: null,
      },
      signal(),
    );
    expect(run.url).toMatch(/\/runs\/\d+$/);
    const posted = h.fake.requests.find((r) => r.path === '/repos/acme/shop/check-runs');
    expect(posted?.body).toEqual({
      name: 'QA',
      head_sha: head,
      status: 'completed',
      conclusion: 'success',
      output: { title: '7 of 7 passed', summary: '| Step |' },
    });
    expect(
      await github.createStatus(
        id,
        shop,
        head,
        { context: 'QA', state: 'success', description: 'ok', targetUrl: null },
        signal(),
      ),
    ).toMatchObject({ url: null });

    // Another tester's comment carries the marker too: only the user's own counts.
    const marker = '<!-- suite:review-summary -->';
    expect(await github.findMarkedComment(id, shop, 128, marker, 'ana', signal())).toBeNull();
    const created = await github.upsertComment(
      id,
      shop,
      128,
      { id: null, body: `${marker}\nfirst` },
      signal(),
    );
    const found = await github.findMarkedComment(id, shop, 128, marker, 'ana', signal());
    expect(found).toMatchObject({ id: created.id, body: `${marker}\nfirst` });
    const updated = await github.upsertComment(
      id,
      shop,
      128,
      { id: created.id, body: `${marker}\nsecond` },
      signal(),
    );
    expect(updated.id).toBe(created.id);
    await expect(
      github.upsertComment(id, shop, 128, { id: '900', body: 'mine now' }, signal()),
    ).rejects.toMatchObject({
      code: 'REMOTE_FORBIDDEN',
    });
  });

  it('says whether an issue can be filed, from the repository and the installation, and files one (WP 14.14a)', async () => {
    const { id, github } = await app();
    const installation = (issues: string | undefined) => ({
      status: 200,
      body: {
        total_count: 2,
        installations: [
          { id: 2, account: { login: 'someone' }, permissions: { issues: 'write' } },
          {
            id: 1,
            account: { login: 'Acme' },
            permissions: { pull_requests: 'write', ...(issues ? { issues } : {}) },
          },
        ],
      },
    });
    h.fake.respondNext(
      { path: '/repos/acme/shop' },
      { status: 200, body: { default_branch: 'main', has_issues: true } },
    );
    h.fake.respondNext({ path: '/user/installations' }, installation('read'));
    expect(await github.issueAccess(id, shop, signal())).toEqual({ enabled: true, permitted: false });
    h.fake.respondNext(
      { path: '/repos/acme/shop' },
      { status: 200, body: { default_branch: 'main', has_issues: false } },
    );
    h.fake.respondNext({ path: '/user/installations' }, installation('write'));
    expect(await github.issueAccess(id, shop, signal())).toEqual({ enabled: false, permitted: true });
    h.fake.respondNext({ path: '/user/installations' }, installation(undefined));
    expect(await github.issueAccess(id, shop, signal())).toEqual({ enabled: null, permitted: false });

    h.fake.respondNext(
      { method: 'POST', path: '/repos/acme/shop/issues' },
      { status: 201, body: { id: 77, number: 9, html_url: 'https://github.com/acme/shop/issues/9' } },
    );
    expect(await github.createIssue(id, shop, { title: 'It fails', body: 'Steps' }, signal())).toEqual({
      id: '77',
      url: 'https://github.com/acme/shop/issues/9',
    });
    expect(h.fake.requests.at(-1)).toMatchObject({
      method: 'POST',
      path: '/repos/acme/shop/issues',
      body: { title: 'It fails', body: 'Steps' },
    });
    // A page on another host is never passed on.
    h.fake.respondNext(
      { method: 'POST', path: '/repos/acme/shop/issues' },
      { status: 201, body: { id: 78, html_url: 'https://evil.example/issues/1' } },
    );
    await expect(github.createIssue(id, shop, { title: 'x', body: 'y' }, signal())).rejects.toMatchObject({
      code: 'IO_ERROR',
    });

    // A token (it replaces the App's sign-in)'s scopes aren't the App's permissions: GitHub doesn't say.
    const token = await h.service.addToken({ kind: 'github', host: 'github.com', token: 'ghp_token' });
    expect(await github.issueAccess(token.id, shop, signal())).toEqual({ enabled: null, permitted: null });
  });

  it('maps rate limits, a missing App, missing items, refusals and invalid requests', async () => {
    const { id, github } = await app();
    await expect(github.pulls(id, repo('limits'), signal())).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      data: { resetAt: expect.any(String) as string },
    });
    await expect(github.pulls(id, repo('legacy'), signal())).rejects.toMatchObject({
      code: 'REMOTE_FORBIDDEN',
      data: { reason: 'appNotInstalled' },
    });
    await expect(github.pull(id, shop, 99_999, signal())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const token = await h.service.addToken({ kind: 'github', host: 'github.com', token: 'ghp_token' });
    const head = (await github.pull(token.id, shop, 128, signal())).headSha;
    await expect(
      github.createCheckRun(
        token.id,
        shop,
        { name: 'QA', headSha: head, conclusion: 'success', title: 't', summary: 's', detailsUrl: null },
        signal(),
      ),
    ).rejects.toMatchObject({ code: 'REMOTE_FORBIDDEN', data: { reason: 'permission' } });
    h.fake.respondNext(
      { method: 'POST', path: '/repos/acme/shop/pulls/128/reviews' },
      { status: 422, body: { message: 'Validation Failed' } },
    );
    await expect(
      github.createReview(token.id, shop, 128, { commitId: head, event: 'COMMENT', body: 'x' }, signal()),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', detail: 'Validation Failed' });
    expect(id).not.toBe(token.id);
  });

  it("reads push and admin from the permissions, and nothing from a value that isn't a flag", async () => {
    const { id, github } = await app();
    h.fake.respondNext(
      { path: '/repos/acme/docs' },
      { status: 200, body: { default_branch: 'main', permissions: { push: false, admin: true } } },
    );
    expect(await github.repository(id, repo('docs'), signal())).toEqual({
      defaultBranch: 'main',
      canPush: false,
      admin: true,
    });
    h.fake.respondNext(
      { path: '/repos/acme/docs' },
      { status: 200, body: { default_branch: 'main', permissions: { push: 'yes', admin: 1 } } },
    );
    expect(await github.repository(id, repo('docs'), signal())).toMatchObject({ canPush: null, admin: null });
  });

  it("skips a pull request whose page isn't on the account's host, and caps titles", async () => {
    const { id, github } = await app();
    h.fake.respondNext(
      { path: '/repos/acme/shop/pulls' },
      {
        status: 200,
        body: [
          rawPull(1),
          rawPull(2, { html_url: 'https://github.com.evil.example/acme/shop/pull/2' }),
          rawPull(3, { html_url: 'javascript:alert(1)' }),
          rawPull(4, { html_url: `https://github.com/acme/shop/pull/4?${'x'.repeat(URL_MAX)}` }),
          rawPull(5, { title: 't'.repeat(PULL_TITLE_MAX + 10) }),
        ],
      },
    );
    const pulls = await github.pulls(id, shop, signal());
    expect(pulls.map((p) => p.number)).toEqual([1, 5]);
    expect(pulls[1]?.title).toBe('t'.repeat(PULL_TITLE_MAX));
    h.fake.respondNext(
      { path: '/repos/acme/shop/pulls/7' },
      { status: 200, body: rawPull(7, { html_url: 'https://evil.example/pull/7' }) },
    );
    await expect(github.pull(id, shop, 7, signal())).rejects.toMatchObject({ code: 'IO_ERROR' });
  });

  it("treats a posted item's page on another host as no page", async () => {
    const { id, github } = await app();
    const head = 'a'.repeat(40);
    h.fake.respondNext(
      { method: 'POST', path: '/repos/acme/shop/pulls/128/reviews' },
      { status: 200, body: { id: 5, html_url: 'https://evil.example/review' } },
    );
    const review = await github.createReview(
      id,
      shop,
      128,
      { commitId: head, event: 'COMMENT', body: 'x' },
      signal(),
    );
    expect(review).toEqual({ id: '5', url: null });
    h.fake.respondNext(
      { method: 'POST', path: '/repos/acme/shop/issues/128/comments' },
      { status: 201, body: { id: 6, html_url: 'https://evil.example/comment' } },
    );
    await expect(
      github.upsertComment(id, shop, 128, { id: null, body: 'x' }, signal()),
    ).rejects.toMatchObject({ code: 'IO_ERROR' });
    const marker = '<!-- suite:review-summary -->';
    h.fake.respondNext(
      { path: '/repos/acme/shop/issues/128/comments' },
      {
        status: 200,
        body: [{ id: 7, body: marker, user: { login: 'ana' }, html_url: 'https://evil.example/comment' }],
      },
    );
    expect(await github.findMarkedComment(id, shop, 128, marker, 'ana', signal())).toBeNull();
  });

  it("keeps a bounded ETag cache, and drops an account's entries when it is removed", async () => {
    h = await harness();
    const id = await signIn(h);
    const removed: ((accountId: string) => void)[] = [];
    const service = h.service;
    const request = vi.fn<AccountsApi['request']>((...args) => service.request(...args));
    const accounts: AccountsApi = {
      forHost: (...args) => service.forHost(...args),
      request,
      onRemoved: (listener) => (removed.push(listener), () => undefined),
    };
    const github = createGitHubApi(accounts);
    const lastEtag = () => request.mock.calls.at(-1)?.[1].etag;

    await github.reviewRequested(id, shop, signal());
    await github.reviewRequested(id, shop, signal());
    expect(lastEtag()).toMatch(/^W\//);
    for (let i = 0; i < ETAG_CACHE_MAX; i++) await github.reviewRequested(id, repo(`r${i}`), signal());
    await github.reviewRequested(id, shop, signal());
    expect(lastEtag()).toBeNull();

    await github.reviewRequested(id, repo('blog'), signal());
    expect(removed).toHaveLength(1);
    removed[0]!(id);
    await github.reviewRequested(id, repo('blog'), signal());
    expect(lastEtag()).toBeNull();
  });

  it('never sends a token to another host, and refuses a redirect to one', async () => {
    const { id, github } = await app();
    await expect(github.pulls(id, { ...shop, host: 'github.acme.internal' }, signal())).rejects.toMatchObject(
      {
        code: 'INVALID_INPUT',
        data: { reason: 'otherHost' },
      },
    );
    h.fake.respondNext(
      { path: '/repos/acme/shop' },
      { status: 302, headers: { location: 'https://evil.example.com/steal' } },
    );
    await expect(github.repository(id, shop, signal())).rejects.toMatchObject({ code: 'EGRESS_DENIED' });
  });
});

// Review Phase 2 plan §3.9 (PR 2): the calls re-testing, preflight, Home and the gate make. Each reads defensively:
// a malformed item is skipped, a list is capped, and nothing GitHub sends is trusted as a ref, a SHA or a page.
describe('the GitHub client, Phase 2', () => {
  const sha = (prefix: string) => prefix.padEnd(40, '0');
  const docs = repo('docs');
  const comparePath = (from: string, to: string) => `/repos/acme/shop/compare/${from}...${to}`;

  it('compares two commits: ahead with its files, identical, and unknown when GitHub can’t say', async () => {
    const { id, github } = await app();
    expect(await github.compare(id, shop, sha('5c4d3e2'), sha('9b8e7d1'), signal())).toEqual({
      status: 'ahead',
      aheadBy: 2,
      files: ['app/Refunds/Totals.php', 'app/Tax/Vat.php'],
      truncated: false,
    });
    expect(h.fake.requests.at(-1)?.query).toMatchObject({ per_page: '1' });
    expect(await github.compare(id, shop, sha('9b8e7d1'), sha('9b8e7d1'), signal())).toMatchObject({
      status: 'identical',
      files: [],
    });
    // A tested commit GitHub collected after a force-push.
    expect(await github.compare(id, shop, sha('1'), sha('9b8e7d1'), signal())).toEqual({
      status: 'unknown',
      aheadBy: null,
      files: [],
      truncated: false,
    });
  });

  it('reads both names of a rename, says when the list stopped at 300, and gives up on what it can’t read', async () => {
    const { id, github } = await app();
    const [from, to] = [sha('a'), sha('b')];
    const answer = (body: unknown) =>
      h.fake.respondNext({ path: comparePath(from, to) }, { status: 200, body });
    answer({
      status: 'diverged',
      ahead_by: 1,
      behind_by: 2,
      files: [{ filename: 'app/New.php', previous_filename: 'app/Old.php', status: 'renamed' }],
    });
    expect(await github.compare(id, shop, from, to, signal())).toEqual({
      status: 'diverged',
      aheadBy: 1,
      files: ['app/New.php', 'app/Old.php'],
      truncated: false,
    });
    answer({
      status: 'ahead',
      ahead_by: 9,
      files: Array.from({ length: 300 }, (_, i) => ({ filename: `f${i}` })),
    });
    expect(await github.compare(id, shop, from, to, signal())).toMatchObject({ truncated: true });
    for (const filename of ['app/a\u0000.php', 'line\nbreak.php', 'x'.repeat(1025)]) {
      answer({ status: 'ahead', ahead_by: 1, files: [{ filename }] });
      expect((await github.compare(id, shop, from, to, signal())).status, JSON.stringify(filename)).toBe(
        'unknown',
      );
    }
    answer({ status: 'sideways', ahead_by: 1, files: [] });
    expect((await github.compare(id, shop, from, to, signal())).status).toBe('unknown');
    // No list of files, or new commits with none listed, tells nothing about what changed (security review of #301).
    for (const body of [
      { status: 'ahead', ahead_by: 2 },
      { status: 'ahead', ahead_by: 2, files: 'app/a.php' },
      { status: 'ahead', ahead_by: 2, files: [] },
      { status: 'diverged', ahead_by: 1, behind_by: 1, files: [] },
    ]) {
      answer(body);
      expect((await github.compare(id, shop, from, to, signal())).status, JSON.stringify(body)).toBe(
        'unknown',
      );
    }
    answer({ status: 'behind', ahead_by: 0, behind_by: 3, files: [] });
    expect((await github.compare(id, shop, from, to, signal())).status).toBe('behind');
    // An answer over the accounts service's 10 MB cap (patches included) is one it can't read.
    answer({
      status: 'ahead',
      ahead_by: 1,
      files: [{ filename: 'big.php', patch: 'x'.repeat(10.5 * 1024 * 1024) }],
    });
    expect((await github.compare(id, shop, from, to, signal())).status).toBe('unknown');
    await expect(github.compare(id, shop, 'main', to, signal())).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(github.compare(id, repo('limits'), from, to, signal())).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
  });

  it("reads a pull request's merged state and merge commit", async () => {
    const { id, github } = await app();
    expect(await github.pull(id, shop, 120, signal())).toMatchObject({
      state: 'closed',
      merged: true,
      mergeSha: sha('e1e2e3f'),
      headSha: sha('7e7e7e1'),
    });
    expect(await github.pull(id, shop, 128, signal())).toMatchObject({
      state: 'open',
      merged: false,
      mergeSha: null,
    });
    // An open pull request's merge_commit_sha is GitHub's test merge, never a merge.
    h.fake.respondNext(
      { path: '/repos/acme/shop/pulls/128' },
      { status: 200, body: { ...rawPull(128), state: 'open', merged: false, merge_commit_sha: sha('f') } },
    );
    expect((await github.pull(id, shop, 128, signal())).mergeSha).toBeNull();
  });

  it("reads a branch's rulesets and classic protection, and nulls for what GitHub doesn't show", async () => {
    const { id, github } = await app();
    expect(await github.branchRules(id, docs, 'main', signal())).toEqual({
      reviewsRequired: 1,
      dismissStale: true,
      checks: [{ context: 'QA', app: true }],
      skippedChecks: 0,
    });
    expect(await github.branchRules(id, shop, 'main', signal())).toBeNull();
    expect(await github.branch(id, docs, 'main', signal())).toEqual({
      sha: expect.stringMatching(/^[0-9a-f]{40}$/) as string,
      protected: true,
      checks: [{ context: 'QA', app: true }],
      skippedChecks: 0,
    });
    expect(await github.branch(id, shop, 'main', signal())).toEqual({
      sha: sha('e1e2e3f'),
      protected: false,
      checks: [],
      skippedChecks: 0,
    });
    expect(await github.branch(id, shop, 'release/1.x', signal())).toMatchObject({
      protected: null,
      checks: null,
    });
    await expect(github.branch(id, shop, 'nope', signal())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(github.branch(id, shop, '--upload-pack=x', signal())).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('skips a required check it can’t name, counting it, and ignores rule types it doesn’t know', async () => {
    const { id, github } = await app();
    h.fake.respondNext(
      { path: '/repos/acme/shop/rules/branches/main' },
      {
        status: 200,
        body: [
          { type: 'deletion' },
          {
            type: 'required_status_checks',
            parameters: {
              required_status_checks: [
                { context: 'x'.repeat(101) },
                { context: 'two\nlines' },
                { context: 'CI' },
              ],
            },
          },
          { type: 'pull_request', parameters: { required_approving_review_count: 2 } },
          { type: 'pull_request', parameters: { required_approving_review_count: 'three' } },
        ],
      },
    );
    expect(await github.branchRules(id, shop, 'main', signal())).toEqual({
      reviewsRequired: 2,
      dismissStale: false,
      checks: [{ context: 'CI', app: false }],
      skippedChecks: 2,
    });
  });

  it('names the pull requests a commit belongs to, skipping a malformed one', async () => {
    const { id, github } = await app();
    const numbers = async (commit: string) =>
      (await github.commitPulls(id, shop, sha(commit), signal())).map((p) => [
        p.number,
        p.merged,
        p.mergeSha,
      ]);
    expect(await numbers('e1e2e3f')).toEqual([[120, true, sha('e1e2e3f')]]);
    expect(await numbers('7e7e7e0')).toEqual([[120, true, sha('e1e2e3f')]]);
    expect(await numbers('3f2a1c0')).toEqual([[128, false, null]]);
    expect(await numbers('d0d1d2d')).toEqual([]);
    h.fake.respondNext(
      { path: `/repos/acme/shop/commits/${sha('3f2a1c0')}/pulls` },
      { status: 200, body: [{ number: 'x' }, rawPull(128, { state: 'open', merged_at: null })] },
    );
    expect(await numbers('3f2a1c0')).toEqual([[128, false, null]]);
  });

  it("lists check runs with their App, statuses with their creator, and a pull request's reviews", async () => {
    const { id, github } = await app();
    const ours = await github.checkRuns(id, shop, sha('7e7e7e1'), 'QA', signal());
    expect(ours).toEqual([
      expect.objectContaining({
        name: 'QA',
        headSha: sha('7e7e7e1'),
        conclusion: 'success',
        appClientId: 'Iv1.test',
        summary: expect.stringContaining('<!-- suite:review-check v1 base="main" head=') as string,
      }),
    ]);
    expect(h.fake.requests.at(-1)?.query).toMatchObject({ check_name: 'QA', filter: 'latest' });
    expect((await github.checkRuns(id, shop, sha('3f2a1c0'), 'QA', signal()))[0]?.appClientId).toBe(
      'Iv1.other',
    );
    expect(await github.reviews(id, shop, 131, signal())).toEqual({
      items: [
        expect.objectContaining({
          login: 'ana',
          association: 'COLLABORATOR',
          bot: false,
          state: 'APPROVED',
          commitId: sha('5c4d3e2'),
        }),
      ],
      truncated: false,
    });
    const token = await h.service.addToken({ kind: 'github', host: 'github.com', token: 'ghp_token' });
    const head = sha('3f2a1c0');
    await github.createStatus(
      token.id,
      shop,
      head,
      { context: 'QA', state: 'success', description: '7 of 7 passed · base main', targetUrl: null },
      signal(),
    );
    expect(await github.statuses(token.id, shop, head, signal())).toEqual([
      expect.objectContaining({
        context: 'QA',
        state: 'success',
        creator: 'ana',
        description: '7 of 7 passed · base main',
      }),
    ]);
  });

  it('reads back what it posted: a check run with its App, and a review', async () => {
    const { id, github } = await app();
    const head = sha('3f2a1c0');
    await github.createCheckRun(
      id,
      shop,
      {
        name: 'QA',
        headSha: head,
        conclusion: 'failure',
        title: 'Base changed: test again',
        summary: 'Again.',
        detailsUrl: null,
      },
      signal(),
    );
    expect(
      (await github.checkRuns(id, shop, head, 'QA', signal())).map((r) => [r.conclusion, r.appClientId]),
    ).toEqual([
      ['failure', 'Iv1.test'],
      ['success', 'Iv1.other'],
    ]);
    await github.createReview(id, shop, 128, { commitId: head, event: 'APPROVE', body: 'Lovely.' }, signal());
    expect((await github.reviews(id, shop, 128, signal())).items).toEqual([
      expect.objectContaining({ login: 'ana', state: 'APPROVED', commitId: head }),
    ]);
  });

  it('pages through reviews 100 at a time, keeps one whose commit is gone, and skips one with no user', async () => {
    const { id, github } = await app();
    const review = (n: number) => ({
      id: n,
      user: { login: `u${n}` },
      state: 'COMMENTED',
      commit_id: sha('3f2a1c0'),
      submitted_at: '2026-10-24T08:00:00Z',
    });
    // A full first page asks for the next one; the fake's own second page is empty.
    h.fake.respondNext(
      { path: '/repos/acme/shop/pulls/128/reviews' },
      { status: 200, body: Array.from({ length: 100 }, (_, i) => review(i + 1)) },
    );
    expect(await github.reviews(id, shop, 128, signal())).toMatchObject({ truncated: false });
    expect(
      h.fake.requests
        .filter((r) => r.path === '/repos/acme/shop/pulls/128/reviews')
        .map((r) => r.query['page']),
    ).toEqual(['1', '2']);
    h.fake.respondNext(
      { path: '/repos/acme/shop/pulls/128/reviews' },
      {
        status: 200,
        body: [
          { ...review(1), user: null },
          { ...review(2), commit_id: null, state: 'CHANGES_REQUESTED' },
          { ...review(3), state: 'MAYBE' },
          {
            ...review(4),
            user: { login: 'cy', type: 'User' },
            state: 'APPROVED',
            author_association: 'MEMBER',
          },
          { ...review(5), user: { login: 'ci[bot]', type: 'Bot' }, author_association: 'NONE' },
          { ...review(6), commit_id: 'HEAD', author_association: 'OWNER'.repeat(20) },
        ],
      },
    );
    expect(
      (await github.reviews(id, shop, 128, signal())).items.map((r) => [
        r.login,
        r.state,
        r.commitId,
        r.association,
        r.bot,
      ]),
    ).toEqual([
      ['u2', 'CHANGES_REQUESTED', null, 'NONE', false],
      ['cy', 'APPROVED', sha('3f2a1c0'), 'MEMBER', false],
      ['ci[bot]', 'COMMENTED', sha('3f2a1c0'), 'NONE', true],
      ['u6', 'COMMENTED', null, 'NONE', false],
    ]);
  });

  it('says reviews are cut short when the tenth page is full', async () => {
    const { id, github } = await app();
    for (let page = 0; page < 10; page++)
      h.fake.respondNext(
        { path: '/repos/acme/shop/pulls/128/reviews' },
        {
          status: 200,
          body: Array.from({ length: 100 }, (_, i) => ({
            id: page * 100 + i + 1,
            user: { login: 'bob' },
            state: 'COMMENTED',
            commit_id: sha('3f2a1c0'),
            submitted_at: '2026-10-24T08:00:00Z',
          })),
        },
      );
    const found = await github.reviews(id, shop, 128, signal());
    expect([found.items.length, found.truncated]).toEqual([1000, true]);
  });

  it('searches review requests across repositories, on the account’s host only, at most 20', async () => {
    const { id, github } = await app();
    const found = await github.searchRequested(id, 'github.com', signal());
    expect(found.map((p) => [p.repository.name, p.number])).toEqual([
      ['shop', 128],
      ['shop', 131],
      ['docs', 12],
    ]);
    expect(found[0]).toMatchObject({
      title: 'Add bulk refunds',
      url: 'https://github.com/acme/shop/pull/128',
    });
    expect(h.fake.requests.at(-1)?.query['q']).toBe('is:pr is:open review-requested:@me archived:false');
    h.fake.respondNext(
      { path: '/search/issues' },
      {
        status: 200,
        body: {
          items: [
            ...Array.from({ length: 25 }, (_, i) => ({
              number: i + 1,
              title: `PR ${i + 1}`,
              html_url: `https://github.com/acme/shop/pull/${i + 1}`,
              repository_url: `${h.fake.url}/repos/acme/shop`,
              updated_at: '2026-10-24T08:00:00Z',
            })),
          ],
        },
      },
    );
    expect(await github.searchRequested(id, 'github.com', signal())).toHaveLength(20);
    h.fake.respondNext(
      { path: '/search/issues' },
      {
        status: 200,
        body: {
          items: [
            {
              number: 1,
              title: 'Elsewhere',
              html_url: 'https://github.com/acme/shop/pull/1',
              repository_url: 'https://evil.example.com/repos/acme/shop',
              updated_at: '2026-10-24T08:00:00Z',
            },
          ],
        },
      },
    );
    expect(await github.searchRequested(id, 'github.com', signal())).toEqual([]);
  });

  it('records the rate limit each account last saw, a 304 included', async () => {
    const { id, github } = await app();
    expect(github.rateLimit(id)).toBeNull();
    await github.pulls(id, shop, signal());
    const first = github.rateLimit(id);
    expect(first).toEqual({ remaining: expect.any(Number) as number, resetAt: expect.any(String) as string });
    await github.pulls(id, shop, signal()); // a 304
    expect(github.rateLimit(id)?.remaining).toBe(first?.remaining);
    const token = await h.service.addToken({ kind: 'github', host: 'github.com', token: 'ghp_token' });
    expect(github.rateLimit(token.id)).toBeNull();
  });

  it('refuses a repository on another host before sending anything, for every new call', async () => {
    const { id, github } = await app();
    const elsewhere = { ...shop, host: 'github.acme.internal' };
    const before = h.fake.requests.length;
    const calls = [
      () => github.compare(id, elsewhere, sha('a'), sha('b'), signal()),
      () => github.branchRules(id, elsewhere, 'main', signal()),
      () => github.branch(id, elsewhere, 'main', signal()),
      () => github.commitPulls(id, elsewhere, sha('a'), signal()),
      () => github.checkRuns(id, elsewhere, sha('a'), 'QA', signal()),
      () => github.statuses(id, elsewhere, sha('a'), signal()),
      () => github.reviews(id, elsewhere, 1, signal()),
      () => github.searchRequested(id, 'github.acme.internal', signal()),
    ];
    for (const call of calls)
      await expect(call()).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'otherHost' } });
    expect(h.fake.requests.length).toBe(before);
  });
});

// The security review of #296 (review Phase 2 plan, PR 2): the search's own rate limit, huge answers, exact names,
// timestamps, ids and pull request numbers.
describe('the GitHub client, Phase 2 hardening', () => {
  const sha = (prefix: string) => prefix.padEnd(40, '0');

  it("keeps the core rate limit when a search answers with GitHub's search limit (30 a minute)", async () => {
    const { id, github } = await app();
    h.fake.respondNext(
      { path: '/search/issues' },
      {
        status: 200,
        headers: { 'x-ratelimit-limit': '30', 'x-ratelimit-remaining': '29' },
        body: { items: [] },
      },
    );
    await github.searchRequested(id, 'github.com', signal());
    // A search alone tells nothing about the core limit.
    expect(github.rateLimit(id)).toBeNull();
    await github.pulls(id, shop, signal());
    const core = github.rateLimit(id);
    expect(core?.remaining).toBeGreaterThan(30);
    h.fake.respondNext(
      { path: '/search/issues' },
      {
        status: 200,
        headers: { 'x-ratelimit-limit': '30', 'x-ratelimit-remaining': '28' },
        body: { items: [] },
      },
    );
    await github.searchRequested(id, 'github.com', signal());
    expect(github.rateLimit(id)).toEqual(core);
    // reviewRequested searches too.
    h.fake.respondNext(
      { path: '/search/issues' },
      {
        status: 200,
        headers: { 'x-ratelimit-limit': '30', 'x-ratelimit-remaining': '27' },
        body: { items: [] },
      },
    );
    await github.reviewRequested(id, repo('blog'), signal());
    expect(github.rateLimit(id)).toEqual(core);
  });

  it('reads a compare answer of 50,000 files quickly: it stops past 300', async () => {
    const { id, github } = await app();
    const [from, to] = [sha('a'), sha('b')];
    const files = Array.from({ length: 50_000 }, (_, i) => ({ filename: `app/f${i}.php` }));
    h.fake.respondNext(
      { path: `/repos/acme/shop/compare/${from}...${to}` },
      { status: 200, body: { status: 'ahead', ahead_by: 1, files } },
    );
    const started = performance.now();
    const found = await github.compare(id, shop, from, to, signal());
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(found).toMatchObject({ status: 'ahead', truncated: true });
    expect(found.files).toHaveLength(300);
    expect(found.files[299]).toBe('app/f299.php');
  });

  it('reads a rules answer of 50,000 checks quickly: it keeps 50 and counts the rest as skipped', async () => {
    const { id, github } = await app();
    const checks = Array.from({ length: 50_000 }, (_, i) => ({ context: `check-${i}` }));
    h.fake.respondNext(
      { path: '/repos/acme/shop/rules/branches/main' },
      {
        status: 200,
        body: [{ type: 'required_status_checks', parameters: { required_status_checks: checks } }],
      },
    );
    const started = performance.now();
    const rules = await github.branchRules(id, shop, 'main', signal());
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(rules?.checks).toHaveLength(50);
    expect(rules?.skippedChecks).toBe(49_950);
  });

  it('matches status contexts exactly, as check names are matched', async () => {
    const { id, github } = await app();
    const commit = sha('3f2a1c0');
    const status = (context: string, n: number) => ({
      id: n,
      context,
      state: 'success',
      description: '',
      created_at: '2026-10-24T08:00:00Z',
      creator: { login: 'ana' },
    });
    h.fake.respondNext(
      { path: `/repos/acme/shop/commits/${commit}/statuses` },
      { status: 200, body: [status(' QA', 1), status('QA ', 2), status('QA', 3)] },
    );
    expect((await github.statuses(id, shop, commit, signal())).map((s) => s.id)).toEqual(['3']);
  });

  // 2.74.0 (review Phase 3 plan §3.5): whether a preview-image status's creator may write to the repository.
  it('asks a login’s permission on the repository, and reads none for a login it doesn’t know or can’t name', async () => {
    const { id, github } = await app();
    for (const [permission, writes] of [
      ['admin', true],
      ['maintain', true],
      ['write', true],
      ['triage', false],
      ['read', false],
    ] as const) {
      h.fake.respondNext(
        { path: '/repos/acme/shop/collaborators/ana/permission' },
        { status: 200, body: { permission } },
      );
      expect(await github.canWrite(id, shop, 'ana', signal()), permission).toBe(writes);
    }
    h.fake.respondNext({ path: '/repos/acme/shop/collaborators/bob/permission' }, { status: 404, body: {} });
    expect(await github.canWrite(id, shop, 'bob', signal())).toBe(false);
    const before = h.fake.requests.length;
    expect(await github.canWrite(id, shop, '../admin', signal())).toBe(false);
    expect(h.fake.requests.length).toBe(before);
  });

  it('skips items whose timestamps aren’t ISO dates, or whose ids are too long', async () => {
    const { id, github } = await app();
    const commit = sha('7e7e7e1');
    const run = (patch: Record<string, unknown>) => ({
      id: 1,
      name: 'QA',
      head_sha: commit,
      status: 'completed',
      conclusion: 'success',
      completed_at: '2026-10-24T08:00:00Z',
      app: { id: 4242, client_id: 'Iv1.test' },
      output: { summary: '' },
      ...patch,
    });
    h.fake.respondNext(
      { path: `/repos/acme/shop/commits/${commit}/check-runs` },
      {
        status: 200,
        body: {
          check_runs: [
            run({ completed_at: 'yesterday' }),
            run({ id: 'x'.repeat(65) }),
            run({ id: 2, app: { id: 'y'.repeat(65), client_id: 'Iv1.test' } }),
            run({ id: 3, app: { id: 4242, client_id: 'not a client id!' } }),
            run({ id: 4 }),
          ],
        },
      },
    );
    expect(
      (await github.checkRuns(id, shop, commit, 'QA', signal())).map((r) => [r.id, r.appId, r.appClientId]),
    ).toEqual([
      ['2', null, 'Iv1.test'],
      ['3', '4242', null],
      ['4', '4242', 'Iv1.test'],
    ]);
    const review = (n: number, submittedAt: unknown) => ({
      id: n,
      user: { login: 'ana' },
      state: 'APPROVED',
      commit_id: commit,
      submitted_at: submittedAt,
    });
    h.fake.respondNext(
      { path: '/repos/acme/shop/pulls/120/reviews' },
      { status: 200, body: [review(1, '24/10/2026'), review(2, '2026-10-24T08:00:00.000Z')] },
    );
    expect((await github.reviews(id, shop, 120, signal())).items.map((r) => r.id)).toEqual(['2']);
    h.fake.respondNext(
      { path: `/repos/acme/shop/commits/${commit}/statuses` },
      {
        status: 200,
        body: [
          { id: 5, context: 'QA', state: 'success', description: '', created_at: 'soon', creator: null },
        ],
      },
    );
    expect(await github.statuses(id, shop, commit, signal())).toEqual([]);
    h.fake.respondNext(
      { path: '/search/issues' },
      {
        status: 200,
        body: {
          items: [
            {
              number: 1,
              title: 'T',
              html_url: 'https://github.com/acme/shop/pull/1',
              repository_url: `${h.fake.url}/repos/acme/shop`,
              updated_at: 'now',
            },
          ],
        },
      },
    );
    expect(await github.searchRequested(id, 'github.com', signal())).toEqual([]);
    h.fake.respondNext(
      { path: '/repos/acme/shop/pulls' },
      { status: 200, body: [rawPull(1, { updated_at: 'today' }), rawPull(2)] },
    );
    expect((await github.pulls(id, shop, signal())).map((p) => p.number)).toEqual([2]);
  });

  it('refuses a pull request number GitHub never gives, before asking', async () => {
    const { id, github } = await app();
    const before = h.fake.requests.length;
    for (const number of [0, -1, 1.5, 2_000_000_000]) {
      await expect(github.reviews(id, shop, number, signal())).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
      await expect(github.pull(id, shop, number, signal())).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    }
    expect(h.fake.requests.length).toBe(before);
  });
});

// Review Phase 3 plan §3.4 (PR 5): the range walk's commit list.
describe('the GitHub client: commits for the range walk', () => {
  const ids = Array.from({ length: 250 }, (_, i) => (i + 1).toString(16).padStart(40, '0'));
  const side = 'f'.repeat(40);
  const history = ids.map((sha, i) => ({ sha, parents: i + 1 < ids.length ? [ids[i + 1]!, side] : [] }));
  const pages = () => h.fake.requests.filter((r) => r.path === '/repos/acme/shop/commits').length;

  it('lists the commits from a sha in pages of 100, the first parent first, up to the most asked', async () => {
    const { id, github } = await app();
    h.fake.setHistory('shop', history);

    const all = await github.commits(id, shop, ids[0]!, 500, signal());
    expect(all.commits).toHaveLength(250);
    expect(all.truncated).toBe(false);
    expect(all.commits[0]).toEqual({ sha: ids[0], parents: [ids[1], side] });
    expect(pages()).toBe(3);

    const some = await github.commits(id, shop, ids[0]!, 200, signal());
    expect(some.commits.map((c) => c.sha)).toEqual(ids.slice(0, 200));
    expect(some.truncated).toBe(true);
    expect(pages()).toBe(5);
  });

  it('refuses a page that doesn’t parse, rather than walking a part of it', async () => {
    const { id, github } = await app();
    h.fake.setHistory('shop', history);
    h.fake.respondNext(
      { path: '/repos/acme/shop/commits' },
      { status: 200, body: [{ sha: 'nope', parents: [] }] },
    );
    await expect(github.commits(id, shop, ids[0]!, 500, signal())).rejects.toMatchObject({
      code: 'IO_ERROR',
    });
    h.fake.respondNext(
      { path: '/repos/acme/shop/commits' },
      { status: 200, body: { message: 'not a list' } },
    );
    await expect(github.commits(id, shop, ids[0]!, 500, signal())).rejects.toMatchObject({
      code: 'IO_ERROR',
    });
  });

  it('refuses a commit id that isn’t one before asking, and answers NOT_FOUND for one GitHub lacks', async () => {
    const { id, github } = await app();
    h.fake.setHistory('shop', history);
    const before = h.fake.requests.length;
    await expect(github.commits(id, shop, 'main', 500, signal())).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(h.fake.requests.length).toBe(before);
    await expect(github.commits(id, shop, 'a'.repeat(40), 500, signal())).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
