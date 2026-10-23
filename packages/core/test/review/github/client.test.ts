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
    expect(await github.repository(id, shop, signal())).toEqual({ defaultBranch: 'main', canPush: true });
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
