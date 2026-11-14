import { afterEach, describe, expect, it } from 'vitest';

import { harness, settled, signIn, testSecrets, type Harness } from './helpers';

// Review Phase 3 plan §3.3.2 and §3.3.3 (PR 2): GitLab accounts through the device authorization grant (scope api) or
// a personal access token, one kind per host, GitLab's rotating refresh tokens (review focus 5), and sign-out, which
// revokes an OAuth token at GitLab. No GitLab token ever reaches a log line or an error.

let h: Harness;
afterEach(async () => h.close());

const user = { method: 'GET', path: '/user', reason: 'api' } as const;
const signal = () => AbortSignal.timeout(5_000);
const oauth = (h: Harness, path: string) => h.gitlab.requests.filter((r) => r.path === path);
const refreshes = (h: Harness) =>
  oauth(h, '/oauth/token').filter((r) => (r.body as { grant_type?: string }).grant_type === 'refresh_token');
const secret = async (h: Harness, id: string, key: 'accessToken' | 'refreshToken') => {
  const sealed = h.store.accountSecrets.get(id, key);
  return sealed === null ? null : testSecrets.decrypt(sealed);
};

describe('GitLab sign-in: the device authorization grant', () => {
  it('asks for scope api on gitlab.com, polls GitLab’s token endpoint, and saves who signed in', async () => {
    h = await harness();
    const id = await signIn(h, { kind: 'gitlab' });

    expect(h.service.list().find((a) => a.id === id)).toMatchObject({
      kind: 'gitlab',
      host: 'gitlab.com',
      login: 'ana',
      auth: 'app',
      state: 'ok',
      tokenExpiresAt: null,
    });
    expect(oauth(h, '/oauth/authorize_device')[0]?.body).toEqual({ client_id: 'gl.test', scope: 'api' });
    expect(oauth(h, '/oauth/token')[0]?.body).toMatchObject({
      client_id: 'gl.test',
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    });
    expect(h.fake.requests).toEqual([]);
  });

  it.each([
    ['gl.denied', 'denied'],
    ['gl.expired', 'expired'],
  ])('ends %s as %s', async (clientId, state) => {
    h = await harness();
    const flow = await h.service.startSignIn({ kind: 'gitlab', clientId }, h.origin);
    expect((await settled(h, flow.flowId)).state).toBe(state);
    expect(h.service.list()).toEqual([]);
  });

  it('waits five seconds more after slow_down, which GitLab answers with a 400', async () => {
    h = await harness();
    const flow = await h.service.startSignIn({ kind: 'gitlab', clientId: 'gl.slow' }, h.origin);
    expect((await settled(h, flow.flowId)).state).toBe('done');
    expect(h.sleeps).toEqual([1000, 6000]);
  });

  it('keeps polling while authorization is pending, until it is approved', async () => {
    h = await harness();
    const flow = await h.service.startSignIn({ kind: 'gitlab', clientId: 'gl.pending' }, h.origin);
    while (oauth(h, '/oauth/token').length < 2) await new Promise((resolve) => setTimeout(resolve, 2));
    h.gitlab.approvePending();
    expect((await settled(h, flow.flowId)).state).toBe('done');
  });

  it('needs a client ID on a self-managed host, which has no default application', async () => {
    h = await harness();
    await expect(
      h.service.startSignIn({ kind: 'gitlab', host: 'gitlab.acme.dev' }, h.origin),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'clientIdRequired' } });
  });

  it('refuses a host another kind already signs in to, before sending anything (hostKindTaken)', async () => {
    h = await harness();
    await signIn(h);
    const sent = h.gitlab.requests.length + h.fake.requests.length;
    await expect(
      h.service.startSignIn({ kind: 'gitlab', host: 'github.com', clientId: 'gl.test' }, h.origin),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'hostKindTaken' } });
    await expect(
      h.service.addToken({ kind: 'gitlab', host: 'github.com', token: 'glpat-ana' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'hostKindTaken' } });
    expect(h.gitlab.requests.length + h.fake.requests.length).toBe(sent);
  });
});

describe('GitLab personal access tokens', () => {
  it('adds a token with its own expiry, read from GitLab', async () => {
    h = await harness();
    const account = await h.service.addToken({ kind: 'gitlab', token: 'glpat-ana' });
    expect(account).toMatchObject({
      kind: 'gitlab',
      host: 'gitlab.com',
      login: 'ana',
      auth: 'token',
      tokenExpiresAt: '2027-01-31T00:00:00.000Z',
    });
    expect(h.gitlab.requests.map((r) => r.path)).toEqual(['/user', '/personal_access_tokens/self']);
  });

  it('refuses a bot’s token (a project or group access token), whose approval never counts', async () => {
    h = await harness();
    await expect(h.service.addToken({ kind: 'gitlab', token: 'glbot-deploy' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'botToken' },
    });
    expect(h.service.list()).toEqual([]);
  });
});

describe('GitLab refresh (review focus 5)', () => {
  it('keeps the rotated pair before any request uses it, and refreshes with the newest refresh token', async () => {
    h = await harness();
    const id = await signIn(h, { kind: 'gitlab' });
    const first = await secret(h, id, 'refreshToken');

    h.gitlab.expireAccessTokens();
    expect((await h.service.request(id, user, signal())).body).toMatchObject({ username: 'ana' });
    const second = await secret(h, id, 'refreshToken');
    expect(second).not.toBe(first);
    expect(refreshes(h)[0]?.body).toMatchObject({ client_id: 'gl.test' });

    // GitLab refuses a used refresh token: a second refresh only works with the one just kept.
    h.gitlab.expireAccessTokens();
    expect((await h.service.request(id, user, signal())).status).toBe(200);
    expect(refreshes(h)).toHaveLength(2);
    expect(h.service.list()[0]?.state).toBe('ok');
  });

  it('refreshes once when two requests race', async () => {
    h = await harness();
    const id = await signIn(h, { kind: 'gitlab' });
    h.gitlab.expireAccessTokens();
    const answers = await Promise.all([
      h.service.request(id, user, signal()),
      h.service.request(id, user, signal()),
    ]);
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    expect(refreshes(h)).toHaveLength(1);
  });

  it('marks the account expired on a refused refresh (invalid_grant), and never retries it', async () => {
    h = await harness();
    const id = await signIn(h, { kind: 'gitlab' });
    h.gitlab.expireAccessTokens();
    h.gitlab.revokeRefreshTokens();
    await expect(h.service.request(id, user, signal())).rejects.toMatchObject({
      code: 'AUTH_FAILED',
      data: { reason: 'expired' },
    });
    expect(h.service.list()[0]?.state).toBe('expired');
    const sent = h.gitlab.requests.length;
    await expect(h.service.request(id, user, signal())).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    expect(h.gitlab.requests).toHaveLength(sent);
    expect(refreshes(h)).toHaveLength(1);
  });
});

describe('GitLab sign-out', () => {
  it('revokes an OAuth token at GitLab, then forgets the account and its tokens', async () => {
    h = await harness();
    const id = await signIn(h, { kind: 'gitlab' });
    await h.service.remove(id);
    expect(oauth(h, '/oauth/revoke').map((r) => r.body)).toEqual([
      { token: '<redacted>', client_id: 'gl.test' },
    ]);
    expect(h.service.list()).toEqual([]);
    expect(h.store.accountSecrets.get(id, 'accessToken')).toBeNull();
  });

  it('never revokes a pasted token, which the user may use elsewhere', async () => {
    h = await harness();
    const account = await h.service.addToken({ kind: 'gitlab', token: 'glpat-ana' });
    await h.service.remove(account.id);
    expect(oauth(h, '/oauth/revoke')).toEqual([]);
    expect(h.service.list()).toEqual([]);
  });

  it('still signs out when GitLab can’t revoke', async () => {
    h = await harness();
    const id = await signIn(h, { kind: 'gitlab' });
    h.gitlab.respondNext({ path: '/oauth/revoke' }, { status: 503, body: { message: 'down' } });
    await h.service.remove(id);
    expect(h.service.list()).toEqual([]);
  });
});

describe('GitLab tokens stay out of logs and errors', () => {
  it('keeps a token GitLab echoes out of the error, and every token out of the logs', async () => {
    h = await harness();
    const account = await h.service.addToken({ kind: 'gitlab', token: 'glpat-ana' });
    h.gitlab.respondNext(
      { path: '/user' },
      { status: 403, body: { message: 'token glpat-ana is not allowed' } },
    );
    const error = await h.service.request(account.id, user, signal()).catch((e: unknown) => e);
    expect(JSON.stringify(error)).toContain('not allowed');
    expect(JSON.stringify(error)).not.toContain('glpat-ana');
    // A sign-in to the same host replaces the token's account, then refreshes once.
    const id = await signIn(h, { kind: 'gitlab', clientId: 'gl.other' });
    h.gitlab.expireAccessTokens();
    await h.service.request(id, user, signal());
    const tokens = [await secret(h, id, 'accessToken'), await secret(h, id, 'refreshToken'), 'glpat-ana'];
    const logged = JSON.stringify(h.logs);
    for (const token of tokens) expect(logged).not.toContain(token);
  });
});
