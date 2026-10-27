import { afterEach, describe, expect, it } from 'vitest';

import { FAKE_GITLAB_CLIENT_ID, startFakeGitLab, type FakeGitLab } from '../src';

// The fake GitLab's own promises (review Phase 3 plan §3.3.7), which the core's tests rely on: the device grant and
// rotating refresh tokens, the kinds of credential told apart and recorded without the credential, encoded project
// paths, and the endpoints of §3.3.6 with their errors.

let gitlab: FakeGitLab | undefined;
afterEach(() => gitlab?.close());

const start = async () => (gitlab = await startFakeGitLab());
const sha = (c: string) => c.repeat(40);

async function form(fake: FakeGitLab, path: string, body: Record<string, string>) {
  const res = await fetch(`${fake.url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  });
  return { status: res.status, body: (await res.json()) as Record<string, string> };
}

async function api(fake: FakeGitLab, path: string, token = 'glpat-ana', init: RequestInit = {}) {
  const res = await fetch(`${fake.url}/api/v4${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...init.headers },
  });
  return {
    status: res.status,
    headers: res.headers,
    body: res.status === 304 ? null : ((await res.json()) as unknown),
  };
}

async function deviceGrant(fake: FakeGitLab, clientId = FAKE_GITLAB_CLIENT_ID) {
  const code = await form(fake, '/oauth/authorize_device', { client_id: clientId, scope: 'api' });
  return form(fake, '/oauth/token', {
    client_id: clientId,
    device_code: code.body['device_code']!,
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
  });
}

describe('the fake GitLab: sign-in', () => {
  it('runs the device grant, answering pending and slow_down as RFC 8628 errors (400)', async () => {
    const fake = await start();
    const code = await form(fake, '/oauth/authorize_device', { client_id: 'gl.slow', scope: 'api' });
    expect(code.body).toMatchObject({ user_code: expect.any(String) as string, interval: 1 });
    expect(code.body['verification_uri']).toBe(`${fake.url}/oauth/device`);
    const poll = () =>
      form(fake, '/oauth/token', {
        client_id: 'gl.slow',
        device_code: code.body['device_code']!,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      });
    expect(await poll()).toEqual({ status: 400, body: { error: 'slow_down' } });
    expect((await poll()).body).toMatchObject({ token_type: 'Bearer', expires_in: 7200, scope: 'api' });

    for (const [client, error] of [
      ['gl.denied', 'access_denied'],
      ['gl.expired', 'expired_token'],
      ['gl.pending', 'authorization_pending'],
    ] as const)
      expect(await deviceGrant(fake, client)).toEqual({ status: 400, body: { error } });
  });

  it('rotates the refresh token on each use, and refuses a used one with invalid_grant', async () => {
    const fake = await start();
    const first = (await deviceGrant(fake)).body;
    const refresh = (token: string) =>
      form(fake, '/oauth/token', {
        grant_type: 'refresh_token',
        refresh_token: token,
        client_id: FAKE_GITLAB_CLIENT_ID,
      });
    const second = await refresh(first['refresh_token']!);
    expect(second.status).toBe(200);
    expect(second.body['refresh_token']).not.toBe(first['refresh_token']);
    expect(await refresh(first['refresh_token']!)).toEqual({ status: 400, body: { error: 'invalid_grant' } });
    expect((await api(fake, '/user', second.body['access_token'])).status).toBe(200);
  });

  it('revokes a token, and records the kind of credential each request carried, never the credential', async () => {
    const fake = await start();
    const { access_token } = (await deviceGrant(fake)).body;
    expect((await api(fake, '/user', access_token)).body).toMatchObject({ username: 'ana', bot: false });
    expect(
      (await form(fake, '/oauth/revoke', { token: access_token!, client_id: FAKE_GITLAB_CLIENT_ID })).status,
    ).toBe(200);
    expect((await api(fake, '/user', access_token)).status).toBe(401);
    expect(fake.requests.filter((r) => r.path === '/user').map((r) => r.auth)).toEqual(['oauth', 'refused']);
    expect(JSON.stringify(fake.requests)).not.toContain(access_token);
    expect(fake.requests.find((r) => r.path === '/user')).toMatchObject({ githubHeaders: false });
  });

  it('tells a person’s token from a bot’s, and gives a token its own expiry', async () => {
    const fake = await start();
    expect((await api(fake, '/user', 'glbot-deploy')).body).toMatchObject({ bot: true });
    expect((await api(fake, '/personal_access_tokens/self')).body).toMatchObject({
      scopes: ['api'],
      expires_at: '2027-01-31',
    });
    expect((await api(fake, '/user', 'bad-token')).status).toBe(401);
  });
});

describe('the fake GitLab: projects and merge requests', () => {
  it('serves a project in a subgroup by its encoded path, and refuses a decoded dot segment', async () => {
    const fake = await start();
    const found = await api(fake, '/projects/acme%2Fweb%2Fstorefront');
    expect(found.body).toMatchObject({
      id: 7,
      path_with_namespace: 'acme/web/storefront',
      default_branch: 'main',
    });
    expect(found.headers.get('ratelimit-remaining')).toMatch(/^\d+$/);
    expect(fake.requests.at(-1)?.path).toBe('/projects/acme%2Fweb%2Fstorefront');
    expect((await api(fake, '/projects/acme%2F..%2Fstorefront')).status).toBe(404);
  });

  it('lists open merge requests, those asking for a review, and answers 304 to a matching ETag', async () => {
    const fake = await start();
    const list = await api(
      fake,
      '/projects/7/merge_requests?state=opened&order_by=updated_at&sort=desc&per_page=100',
    );
    const iids = (list.body as { iid: number }[]).map((mr) => mr.iid);
    expect(iids.sort()).toEqual([12, 13, 14, 15]);
    const again = await api(
      fake,
      '/projects/7/merge_requests?state=opened&order_by=updated_at&sort=desc&per_page=100',
      'glpat-ana',
      {
        headers: { 'if-none-match': list.headers.get('etag')! },
      },
    );
    expect(again.status).toBe(304);
    const asked = await api(fake, '/merge_requests?scope=all&state=opened&reviewer_username=ana&per_page=20');
    expect((asked.body as { references: { full: string } }[]).map((mr) => mr.references.full).sort()).toEqual(
      ['acme/shop!21', 'acme/web/storefront!12'],
    );
  });

  it('approves only the head it is given (409 otherwise), and unapproves', async () => {
    const fake = await start();
    const approve = (head: string) =>
      api(fake, '/projects/7/merge_requests/12/approve', 'glpat-ana', {
        method: 'POST',
        body: JSON.stringify({ sha: head }),
      });
    expect((await approve(sha('b'))).status).toBe(409);
    expect((await approve(sha('a'))).status).toBe(201);
    expect((await api(fake, '/projects/7/merge_requests/12/approvals')).body).toMatchObject({
      approved_by: [{ user: { username: 'ana' } }],
    });
    expect(
      (await api(fake, '/projects/7/merge_requests/12/unapprove', 'glpat-ana', { method: 'POST' })).status,
    ).toBe(201);
    expect((await api(fake, '/projects/7/merge_requests/12/approvals')).body).toMatchObject({
      approved_by: [],
    });
  });

  it('keeps notes, statuses and external status check responses where the reads see them', async () => {
    const fake = await start();
    const note = await api(fake, '/projects/8/merge_requests/21/notes', 'glpat-ana', {
      method: 'POST',
      body: JSON.stringify({ body: '<!-- suite:review-summary -->\nok' }),
    });
    expect(note.status).toBe(201);
    const id = (note.body as { id: number }).id;
    expect(
      (
        await api(fake, `/projects/8/merge_requests/21/notes/${id}`, 'glpat-ana', {
          method: 'PUT',
          body: JSON.stringify({ body: 'again' }),
        })
      ).body,
    ).toMatchObject({ id, body: 'again' });
    await api(fake, `/projects/8/statuses/${sha('d')}`, 'glpat-ana', {
      method: 'POST',
      body: JSON.stringify({ state: 'success', name: 'QA', description: 'ok' }),
    });
    expect((await api(fake, `/projects/8/repository/commits/${sha('d')}/statuses`)).body).toMatchObject([
      { name: 'QA', status: 'success', author: { username: 'ana' } },
    ]);
    const [check] = (await api(fake, '/projects/8/external_status_checks')).body as {
      id: number;
      name: string;
    }[];
    expect(check).toMatchObject({ name: 'QA' });
    const response = await api(fake, '/projects/8/merge_requests/21/status_check_responses', 'glpat-ana', {
      method: 'POST',
      body: JSON.stringify({ sha: sha('d'), external_status_check_id: check!.id, status: 'passed' }),
    });
    expect(response.status).toBe(201);
    expect((await api(fake, '/projects/8/merge_requests/21/status_checks')).body).toMatchObject([
      { name: 'QA', status: 'passed' },
    ]);
    expect((await api(fake, '/projects/8/approvals')).body).toMatchObject({ reset_approvals_on_push: false });
  });

  it('answers the reads of re-testing, preflight and the gate', async () => {
    const fake = await start();
    expect((await api(fake, '/projects/7/repository/branches/main')).body).toMatchObject({
      name: 'main',
      commit: { id: sha('c') },
      protected: true,
    });
    expect((await api(fake, '/projects/7/members/all/3')).body).toMatchObject({
      username: 'rita',
      access_level: 20,
    });
    const file = (await api(fake, `/projects/7/repository/files/${encodeURIComponent('README.md')}?ref=main`))
      .body as {
      content: string;
    };
    expect(Buffer.from(file.content, 'base64').toString('utf8')).toContain('storefront');
    expect((await api(fake, `/projects/7/repository/commits/${sha('c')}/merge_requests`)).body).toMatchObject(
      [{ iid: 16, state: 'merged', merge_commit_sha: sha('c') }],
    );
    expect(
      (await api(fake, `/projects/7/repository/commits?ref_name=${sha('c')}&per_page=100`)).body,
    ).toMatchObject([
      { id: sha('c'), parent_ids: [sha('b')] },
      { id: sha('b'), parent_ids: [] },
    ]);
    expect(
      (await api(fake, `/projects/7/repository/compare?from=${sha('b')}&to=${sha('c')}`)).body,
    ).toMatchObject({ diffs: [{ new_path: 'app/Refunds.php' }] });
  });

  it('answers a canned error to the next matching request', async () => {
    const fake = await start();
    fake.respondNext(
      { path: '/user' },
      { status: 429, headers: { 'retry-after': '30' }, body: { message: 'slow' } },
    );
    expect((await api(fake, '/user')).status).toBe(429);
    expect((await api(fake, '/user')).status).toBe(200);
  });
});
