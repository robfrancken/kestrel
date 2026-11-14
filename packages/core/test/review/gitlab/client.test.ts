import { brand } from '@suite/brand';
import { SUMMARY_COMMENT_MARKER } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { createGitLabApi } from '#core/applets/review/gitlab/client';
import { approvedMarker, checkMarker } from '#core/applets/review/markdown';
import { harness, type Harness } from '../../accounts/helpers';

// Review Phase 3 plan §3.3.4–§3.3.6 (PR 4): the GitLab client behind the provider interface, against the fake
// GitLab (test/fake-gitlab). A project is named by its encoded path once, then by its id; merge requests are pull
// requests numbered by iid; approvals are bound to a head; reviews are derived from approvals, each approver's access
// level and their newest marked note.

let h: Harness;
afterEach(async () => h.close());

const storefront = { host: 'gitlab.com', owner: 'acme/web', name: 'storefront' };
const shop = { host: 'gitlab.com', owner: 'acme', name: 'shop' };
const sha = (c: string) => c.repeat(40);
const signal = () => AbortSignal.timeout(5_000);
const PROJECT_FILE = `.${brand.executableName}/project.json`;

async function gitlab() {
  h = await harness();
  const account = await h.service.addToken({ kind: 'gitlab', token: 'glpat-ana' });
  return { id: account.id, api: createGitLabApi(h.service) };
}

/** Another user's own call to the fake GitLab: their approval or note. */
const as = (user: string, method: string, path: string, body?: unknown) =>
  fetch(`${h.gitlab.url}/api/v4${path}`, {
    method,
    headers: { authorization: `Bearer glpat-${user}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const paths = () => h.gitlab.requests.map((r) => r.path);

describe('the GitLab client', () => {
  it('is GitLab, with its capabilities', async () => {
    const { api } = await gitlab();
    expect(api.kind).toBe('gitlab');
    expect(api.capabilities).toEqual({
      checkRuns: false,
      appIdentity: false,
      installations: false,
      approvalPinnedToHead: true,
      externalChecks: true,
      requestChanges: false,
    });
  });

  // 2.74.0 (review Phase 3 plan §3.5): whether a preview-image status's creator may write, as a Developer or above.
  it('reads a login’s access to the project, inherited too, and none for a login it doesn’t know', async () => {
    const { id, api } = await gitlab();
    for (const [level, writes] of [
      [30, true],
      [40, true],
      [20, false],
    ] as const) {
      h.gitlab.respondNext({ path: '/users' }, { status: 200, body: [{ id: 42, username: 'ana' }] });
      h.gitlab.respondNext(
        { path: '/projects/8/members/all/42' },
        { status: 200, body: { access_level: level } },
      );
      expect(await api.canWrite(id, shop, 'ana', signal()), String(level)).toBe(writes);
    }
    h.gitlab.respondNext({ path: '/users' }, { status: 200, body: [] });
    expect(await api.canWrite(id, shop, 'nobody', signal())).toBe(false);
    expect(await api.canWrite(id, shop, 'a b', signal())).toBe(false);
  });

  it('names a project in a subgroup by its encoded path once, then by its id', async () => {
    const { id, api } = await gitlab();
    expect(await api.repository(id, storefront, signal())).toEqual({
      defaultBranch: 'main',
      canPush: true,
      admin: false,
    });
    await api.pulls(id, storefront, signal());
    await api.pull(id, storefront, 12, signal());
    expect(paths().filter((p) => p.startsWith('/projects/'))).toEqual([
      '/projects/acme%2Fweb%2Fstorefront',
      '/projects/7/merge_requests',
      '/projects/7/merge_requests/12',
    ]);
  });

  it('lists open merge requests as pull requests, those asking the user for a review, and one in detail', async () => {
    const { id, api } = await gitlab();
    const pulls = await api.pulls(id, storefront, signal());
    expect(pulls.map((p) => [p.number, p.fork, p.draft]).sort()).toEqual([
      [12, false, false],
      [13, true, false],
      [14, false, true],
      [15, false, false],
    ]);
    expect(pulls.find((p) => p.number === 12)).toMatchObject({
      title: 'Merge request 12',
      url: 'https://gitlab.com/acme/web/storefront/-/merge_requests/12',
      author: { login: 'bob' },
      headRef: 'feature/12',
      headSha: sha('a'),
      baseRef: 'main',
    });
    expect(await api.reviewRequested(id, storefront, signal())).toEqual([12]);
    expect(await api.pull(id, storefront, 12, signal())).toMatchObject({
      state: 'open',
      merged: false,
      mergeSha: null,
      body: 'Adds things.',
    });
    expect(await api.pull(id, storefront, 16, signal())).toMatchObject({
      state: 'closed',
      merged: true,
      mergeSha: sha('c'),
    });
  });

  it('reads the project file at a ref, and none where there is none', async () => {
    const { id, api } = await gitlab();
    const file = await api.file(id, storefront, PROJECT_FILE, 'main', signal());
    expect(JSON.parse(file!.text)).toMatchObject({ version: 1 });
    expect(paths().at(-1)).toBe(`/projects/7/repository/files/${encodeURIComponent(PROJECT_FILE)}`);
    expect(await api.file(id, storefront, PROJECT_FILE, 'feature/none', signal())).toBeNull();
  });

  it('writes the tester’s summary note once, then edits it, and finds only theirs', async () => {
    const { id, api } = await gitlab();
    await as('bob', 'POST', '/projects/7/merge_requests/12/notes', {
      body: `${SUMMARY_COMMENT_MARKER}\nbob's`,
    });
    expect(
      await api.findMarkedComment(id, storefront, 12, SUMMARY_COMMENT_MARKER, 'ana', signal()),
    ).toBeNull();
    const made = await api.upsertComment(
      id,
      storefront,
      12,
      { id: null, body: `${SUMMARY_COMMENT_MARKER}\nok` },
      signal(),
    );
    expect(made.url).toMatch(/\/-\/merge_requests\/12#note_\d+$/);
    expect(
      await api.findMarkedComment(id, storefront, 12, SUMMARY_COMMENT_MARKER, 'ana', signal()),
    ).toMatchObject({
      id: made.id,
    });
    await api.upsertComment(
      id,
      storefront,
      12,
      { id: made.id, body: `${SUMMARY_COMMENT_MARKER}\nagain` },
      signal(),
    );
    expect(
      (await api.findMarkedComment(id, storefront, 12, SUMMARY_COMMENT_MARKER, 'ana', signal()))?.body,
    ).toContain('again');
  });

  it('approves the tested head, answers REVIEW_STALE for one that moved, and unapproves', async () => {
    const { id, api } = await gitlab();
    const approve = (commitId: string) =>
      api.createReview(id, storefront, 12, { commitId, event: 'APPROVE', body: '' }, signal());
    await expect(approve(sha('b'))).rejects.toMatchObject({
      code: 'REVIEW_STALE',
      data: { testedSha: sha('b'), headSha: sha('a') },
    });
    expect((await approve(sha('a'))).url).toBe('https://gitlab.com/acme/web/storefront/-/merge_requests/12');
    await api.unapprove(id, storefront, 12, signal());
    // Not approved (any more): nothing to withdraw, and no error.
    await api.unapprove(id, storefront, 12, signal());
  });

  it('sets commit statuses and reads them back newest first, failure as GitLab’s failed', async () => {
    const { id, api } = await gitlab();
    await api.createStatus(
      id,
      shop,
      sha('d'),
      { context: 'QA', state: 'success', description: 'ok', targetUrl: null },
      signal(),
    );
    await api.createStatus(
      id,
      shop,
      sha('d'),
      {
        context: 'QA',
        state: 'failure',
        description: 'no',
        targetUrl: 'https://gitlab.com/acme/shop/-/merge_requests/21',
      },
      signal(),
    );
    expect(h.gitlab.requests.at(-1)?.body).toMatchObject({ state: 'failed', name: 'QA' });
    expect(
      (await api.statuses(id, shop, sha('d'), signal())).map((s) => [s.context, s.state, s.creator]),
    ).toEqual([
      ['QA', 'failure', 'ana'],
      ['QA', 'success', 'ana'],
    ]);
  });

  it('answers the external status check named like the check, and finds none where there is none', async () => {
    const { id, api } = await gitlab();
    const check = await api.externalCheck(id, shop, 21, 'QA', signal());
    expect(check).toEqual({ id: '51', name: 'QA' });
    expect(await api.externalCheck(id, shop, 21, 'Design', signal())).toBeNull();
    await api.respondExternalCheck(
      id,
      shop,
      21,
      { checkId: '51', sha: sha('d'), status: 'passed' },
      signal(),
    );
    expect(h.gitlab.requests.at(-1)?.body).toEqual({
      sha: sha('d'),
      external_status_check_id: 51,
      status: 'passed',
    });
  });

  it('derives reviews from the approvals, each approver’s access level, and their newest marked note', async () => {
    const { id, api } = await gitlab();
    const note = (user: string, head: string) =>
      as(user, 'POST', '/projects/7/merge_requests/12/notes', {
        body: `ok\n${approvedMarker(head)}\n${checkMarker('main', head)}`,
      });
    for (const user of ['ana', 'rita', 'bob'] as const)
      await as(user, 'POST', '/projects/7/merge_requests/12/approve', { sha: sha('a') });
    await fetch(`${h.gitlab.url}/api/v4/projects/7/merge_requests/12/approve`, {
      method: 'POST',
      headers: { authorization: 'Bearer glbot-deploy', 'content-type': 'application/json' },
      body: '{}',
    });
    await note('ana', sha('a'));
    await note('rita', sha('a'));
    await note('bob', sha('f'));

    const { items, truncated } = await api.reviews(id, storefront, 12, signal());

    expect(truncated).toBe(false);
    expect(items.map((r) => [r.login, r.association, r.bot, r.state, r.commitId])).toEqual([
      ['ana', 'MEMBER', false, 'APPROVED', sha('a')],
      ['rita', 'NONE', false, 'APPROVED', sha('a')],
      ['bob', 'MEMBER', false, 'APPROVED', sha('f')],
      ['project_7_bot_deploy', 'MEMBER', true, 'APPROVED', null],
    ]);
  });

  it('reads the gate’s merge requests of a commit, the commit walk, a branch, its rules and a comparison', async () => {
    const { id, api } = await gitlab();
    expect(await api.commitPulls(id, storefront, sha('c'), signal())).toMatchObject([
      { number: 16, merged: true, mergeSha: sha('c'), headSha: sha('e') },
    ]);
    expect(await api.commits(id, storefront, sha('c'), 500, signal())).toEqual({
      commits: [
        { sha: sha('c'), parents: [sha('b')] },
        { sha: sha('b'), parents: [] },
      ],
      truncated: false,
    });
    expect(await api.branch(id, storefront, 'main', signal())).toMatchObject({
      sha: sha('c'),
      protected: true,
    });
    expect(await api.branchRules(id, storefront, 'main', signal())).toMatchObject({ dismissStale: true });
    expect(await api.branchRules(id, shop, 'main', signal())).toMatchObject({
      dismissStale: false,
      checks: [{ context: 'QA', app: false }],
    });
    expect(await api.compare(id, storefront, sha('b'), sha('c'), signal())).toMatchObject({
      status: 'ahead',
      files: ['app/Refunds.php'],
    });
  });

  it('lists the projects the user can test, and the merge requests asking them for a review everywhere', async () => {
    const { id, api } = await gitlab();
    expect((await api.installedRepositories(id, 'gitlab.com', signal())).items).toEqual([storefront, shop]);
    expect(
      (await api.searchRequested(id, 'gitlab.com', signal())).map((p) => [p.repository, p.number]),
    ).toEqual([
      [storefront, 12],
      [shop, 21],
    ]);
  });

  it('refuses a branch that isn’t one and another host before any request', async () => {
    const { id, api } = await gitlab();
    const sent = h.gitlab.requests.length;
    await expect(api.branch(id, storefront, 'feature/a%2F..%2Fb', signal())).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(api.pulls(id, { ...storefront, host: 'gitlab.acme.dev' }, signal())).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(h.gitlab.requests).toHaveLength(sent);
  });

  it('answers a 304 from its ETag, keeps GitLab’s rate limit, and maps GitLab’s errors', async () => {
    const { id, api } = await gitlab();
    await api.pulls(id, storefront, signal());
    const after = api.rateLimit(id)!.remaining;
    await api.pulls(id, storefront, signal());
    expect(api.rateLimit(id)!.remaining).toBe(after);

    for (const [status, code] of [
      [403, 'REMOTE_FORBIDDEN'],
      [404, 'NOT_FOUND'],
      [429, 'RATE_LIMITED'],
    ] as const) {
      h.gitlab.respondNext({ path: '/projects/7/merge_requests/12' }, { status, body: { message: 'no' } });
      await expect(api.pull(id, storefront, 12, signal()), String(status)).rejects.toMatchObject({ code });
    }
    h.gitlab.respondNext(
      { path: '/projects/7/merge_requests/12' },
      {
        status: 403,
        body: { error: 'insufficient_scope', error_description: 'The request requires higher privileges' },
      },
    );
    await expect(api.pull(id, storefront, 12, signal())).rejects.toMatchObject({
      code: 'REMOTE_FORBIDDEN',
      message: expect.stringContaining('api scope') as string,
    });
  });

  it('records an approval that already stands as done, never approving twice (#358 B2)', async () => {
    const { id, api } = await gitlab();
    const approve = () =>
      api.createReview(id, storefront, 12, { commitId: sha('a'), event: 'APPROVE', body: '' }, signal());
    await approve();
    await approve();
    expect(paths().filter((p) => p.endsWith('/approve'))).toHaveLength(1);
    expect(h.service.list()[0]?.state).toBe('ok');
  });

  it('refuses to approve, sending nothing, where the user can’t approve', async () => {
    const { id, api } = await gitlab();
    // !15 is ana's own.
    await expect(
      api.createReview(id, storefront, 15, { commitId: sha('a'), event: 'APPROVE', body: '' }, signal()),
    ).rejects.toMatchObject({ code: 'REMOTE_FORBIDDEN' });
    expect(paths().filter((p) => p.endsWith('/approve'))).toEqual([]);
  });

  it('answers reviews as truncated when the notes run past what is read', async () => {
    const { id, api } = await gitlab();
    await as('rita', 'POST', '/projects/7/merge_requests/12/approve', { sha: sha('a') });
    const page = Array.from({ length: 100 }, (_, i) => ({
      id: i + 1,
      body: 'chatter',
      author: { id: 2, username: 'bob' },
      system: false,
      created_at: '2026-10-27T09:00:00.000Z',
    }));
    for (let n = 0; n < 10; n++)
      h.gitlab.respondNext({ path: '/projects/7/merge_requests/12/notes' }, { status: 200, body: page });
    expect((await api.reviews(id, storefront, 12, signal())).truncated).toBe(true);
  });

  it('reads no stale-approval setting as unknown, and names gitlab.com in an answer it can’t read', async () => {
    const { id, api } = await gitlab();
    h.gitlab.respondNext({ path: '/projects/7/approvals' }, { status: 200, body: {} });
    expect(await api.branchRules(id, storefront, 'main', signal())).toMatchObject({ dismissStale: null });
    h.gitlab.respondNext({ path: '/projects/7/merge_requests/12' }, { status: 200, body: {} });
    await expect(api.pull(id, storefront, 12, signal())).rejects.toMatchObject({
      code: 'IO_ERROR',
      message: expect.stringContaining('gitlab.com') as string,
    });
  });

  it('leaves out a merge request whose link or author is longer than the contract holds', async () => {
    const { id, api } = await gitlab();
    const mr = (iid: number, patch: Record<string, unknown>) => ({
      iid,
      title: `Merge request ${iid}`,
      web_url: `https://gitlab.com/acme/web/storefront/-/merge_requests/${iid}`,
      author: { username: 'bob' },
      source_branch: 'feature/x',
      target_branch: 'main',
      sha: sha('a'),
      state: 'opened',
      source_project_id: 7,
      target_project_id: 7,
      updated_at: '2026-10-27T09:00:00.000Z',
      ...patch,
    });
    await api.repository(id, storefront, signal());
    h.gitlab.respondNext(
      { path: '/projects/7/merge_requests' },
      {
        status: 200,
        body: [
          mr(1, {}),
          mr(2, { web_url: `https://gitlab.com/acme/web/storefront/-/merge_requests/2?${'x'.repeat(3000)}` }),
          mr(3, { author: { username: 'b'.repeat(300) } }),
        ],
      },
    );
    expect((await api.pulls(id, storefront, signal())).map((p) => p.number)).toEqual([1]);
  });

  it('says whether a project takes issues, and files one with its quick actions inert (WP 14.14a)', async () => {
    const { id, api } = await gitlab();
    h.gitlab.respondNext(
      { path: '/projects/acme%2Fweb%2Fstorefront' },
      {
        status: 200,
        body: { id: 7, default_branch: 'main', issues_enabled: true, issues_access_level: 'disabled' },
      },
    );
    expect(await api.issueAccess(id, storefront, signal())).toEqual({ enabled: false, permitted: null });
    h.gitlab.respondNext(
      { path: '/projects/acme%2Fweb%2Fstorefront' },
      { status: 200, body: { id: 7, default_branch: 'main', issues_enabled: true } },
    );
    expect(await api.issueAccess(id, storefront, signal())).toEqual({ enabled: true, permitted: null });

    h.gitlab.respondNext(
      { method: 'POST', path: '/projects/7/issues' },
      {
        status: 201,
        body: { id: 501, iid: 3, web_url: 'https://gitlab.com/acme/web/storefront/-/issues/3' },
      },
    );
    expect(
      await api.createIssue(id, storefront, { title: 'It fails', body: 'Steps\n/close' }, signal()),
    ).toEqual({
      id: '3',
      url: 'https://gitlab.com/acme/web/storefront/-/issues/3',
    });
    expect(h.gitlab.requests.at(-1)).toMatchObject({
      method: 'POST',
      path: '/projects/7/issues',
      body: { title: 'It fails', description: 'Steps\n\\/close' },
    });
    h.gitlab.respondNext(
      { method: 'POST', path: '/projects/7/issues' },
      { status: 201, body: { iid: 4, web_url: 'https://evil.example/-/issues/4' } },
    );
    await expect(api.createIssue(id, storefront, { title: 'x', body: 'y' }, signal())).rejects.toMatchObject({
      code: 'IO_ERROR',
    });
  });

  it('neutralises GitLab quick actions in a note: a line starting with / never runs', async () => {
    const { id, api } = await gitlab();
    await api.upsertComment(
      id,
      storefront,
      12,
      { id: null, body: 'Tested.\n/merge\n  /close\na/b' },
      signal(),
    );
    expect(h.gitlab.requests.at(-1)?.body).toEqual({ body: 'Tested.\n\\/merge\n  \\/close\na/b' });
  });
});
