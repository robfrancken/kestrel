import { afterEach, describe, expect, it } from 'vitest';

import { harness, signIn, type Harness } from './helpers';

// Review design §3.2: user access tokens last 8 hours; the core refreshes 5 minutes before they expire, once for
// concurrent requests, and once more after a 401, before giving up with AUTH_FAILED.

let h: Harness;
afterEach(async () => h.close());

const user = { method: 'GET', path: '/user', reason: 'api' } as const;
const refreshes = (h: Harness) =>
  h.fake.requests.filter(
    (r) => (r.body as { grant_type?: string } | undefined)?.grant_type === 'refresh_token',
  );

describe('token refresh', () => {
  it('refreshes an access token that expires within five minutes, once for concurrent requests', async () => {
    h = await harness({ accessTokenSeconds: 120 });
    const id = await signIn(h);
    const [a, b] = await Promise.all([
      h.service.request(id, user, AbortSignal.timeout(5_000)),
      h.service.request(id, user, AbortSignal.timeout(5_000)),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(refreshes(h)).toHaveLength(1);
    expect(h.store.accounts.get(id)?.accessExpiresAt).not.toBeNull();
  });

  it('refreshes after a 401 and retries once', async () => {
    h = await harness();
    const id = await signIn(h);
    h.fake.expireAccessTokens();
    const answer = await h.service.request(id, user, AbortSignal.timeout(5_000));
    expect(answer.body).toMatchObject({ login: 'ana' });
    expect(refreshes(h)).toHaveLength(1);
    expect(h.fake.requests.filter((r) => r.path === '/user').map((r) => r.auth)).toEqual([
      'app',
      'refused',
      'app',
    ]);
  });

  it('marks the account expired when the refresh is refused, and asks for a new sign-in', async () => {
    h = await harness();
    const id = await signIn(h);
    h.fake.expireAccessTokens();
    h.fake.revokeRefreshTokens();
    await expect(h.service.request(id, user, AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'AUTH_FAILED',
      data: { reason: 'expired' },
    });
    expect(h.service.list()[0]?.state).toBe('expired');
    expect(h.broadcasts.map((b) => b.payload)).toContainEqual({ accountId: id, reason: 'expired' });
    // An expired account sends nothing more.
    const sent = h.fake.requests.length;
    await expect(h.service.request(id, user, AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'AUTH_FAILED',
    });
    expect(h.fake.requests).toHaveLength(sent);
  });

  it('keeps the account when the host fails a refresh (5xx), and refreshes on the next request', async () => {
    h = await harness();
    const id = await signIn(h);
    h.fake.expireAccessTokens();
    h.fake.respondNext(
      { method: 'POST', path: '/login/oauth/access_token' },
      { status: 503, body: { message: 'Service unavailable' } },
    );
    await expect(h.service.request(id, user, AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'IO_ERROR',
      retryable: true,
    });
    expect(h.service.list()[0]?.state).toBe('ok');
    expect(h.broadcasts.map((b) => b.payload)).not.toContainEqual({ accountId: id, reason: 'expired' });
    const answer = await h.service.request(id, user, AbortSignal.timeout(5_000));
    expect(answer.body).toMatchObject({ login: 'ana' });
  });

  it('marks the account expired when the host refuses a refresh (4xx)', async () => {
    h = await harness();
    const id = await signIn(h);
    h.fake.expireAccessTokens();
    h.fake.respondNext(
      { method: 'POST', path: '/login/oauth/access_token' },
      { status: 400, body: { message: 'Bad request' } },
    );
    await expect(h.service.request(id, user, AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'AUTH_FAILED',
      data: { reason: 'expired' },
    });
    expect(h.service.list()[0]?.state).toBe('expired');
  });

  it('gives up after a second 401, and marks a refused token revoked', async () => {
    h = await harness();
    const id = await signIn(h);
    h.fake.respondNext({ path: '/user' }, { status: 401, body: { message: 'Bad credentials' } });
    h.fake.respondNext({ path: '/user' }, { status: 401, body: { message: 'Bad credentials' } });
    await expect(h.service.request(id, user, AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'AUTH_FAILED',
      data: { reason: 'revoked' },
    });
    expect(h.service.list()[0]?.state).toBe('expired');

    const token = await h.service.addToken({ kind: 'github', host: 'github.com', token: 'ghp_pasted' });
    h.fake.respondNext({ path: '/user' }, { status: 401, body: { message: 'Bad credentials' } });
    await expect(h.service.request(token.id, user, AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'AUTH_FAILED',
      data: { reason: 'revoked' },
    });
    expect(refreshes(h)).toHaveLength(1);
  });
});
