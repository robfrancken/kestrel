import { afterEach, describe, expect, it } from 'vitest';

import type { AccountsDeps } from '#core/accounts/service';
import { harness, settled, signIn, testSecrets, type Harness } from './helpers';

// The security review of #353 (review Phase 3 PR 2's follow-up): a refresh that outlives the request that started it,
// expiry only when the host refuses the refresh, one kind per host even when two sign-ins race, the exact token kept
// out of errors, the old OAuth token revoked when a sign-in replaces it, the device grant's error capped, and one
// sign-out per account at a time.

let h: Harness;
afterEach(async () => h.close());

const user = { method: 'GET', path: '/user', reason: 'api' } as const;
const signal = () => AbortSignal.timeout(5_000);
const oauth = (path: string) => h.gitlab.requests.filter((r) => r.path === path);
const refreshes = () =>
  oauth('/oauth/token').filter((r) => (r.body as { grant_type?: string }).grant_type === 'refresh_token');
const secret = async (id: string, key: 'accessToken' | 'refreshToken') => {
  const sealed = h.store.accountSecrets.get(id, key);
  return sealed === null ? null : testSecrets.decrypt(sealed);
};
const until = async (done: () => boolean) => {
  while (!done()) await new Promise((resolve) => setTimeout(resolve, 2));
};
const asUser = (token: string) =>
  fetch(`${h.gitlab.url}/api/v4/user`, { headers: { authorization: `Bearer ${token}` } });

describe('refresh', () => {
  it('keeps GitLab’s rotated pair when the request that started the refresh gives up', async () => {
    h = await harness();
    const id = await signIn(h, { kind: 'gitlab' });
    h.gitlab.expireAccessTokens();
    const release = h.gitlab.holdNext('/oauth/token');
    const caller = new AbortController();

    const asked = h.service.request(id, user, caller.signal);
    await until(() => refreshes().length === 1);
    caller.abort();
    await expect(asked).rejects.toMatchObject({ code: 'CANCELLED' });
    release();

    // The rotated pair was kept: the next refresh uses it, and GitLab accepts it.
    h.gitlab.expireAccessTokens();
    expect((await h.service.request(id, user, signal())).status).toBe(200);
    expect(refreshes()).toHaveLength(2);
    expect(h.service.list()[0]?.state).toBe('ok');
  });

  it('expires the account only when the host refuses the refresh (400 or 401), never on a 429 or a 403', async () => {
    h = await harness();
    const id = await signIn(h, { kind: 'gitlab' });
    h.gitlab.expireAccessTokens();
    h.gitlab.respondNext(
      { path: '/oauth/token' },
      { status: 429, headers: { 'retry-after': '1' }, body: {} },
    );
    await expect(h.service.request(id, user, signal())).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    h.gitlab.respondNext(
      { path: '/oauth/token' },
      { status: 403, body: { message: 'Blocked by the firewall' } },
    );
    await expect(h.service.request(id, user, signal())).rejects.toMatchObject({ code: 'REMOTE_FORBIDDEN' });
    expect(h.service.list()[0]?.state).toBe('ok');

    h.gitlab.revokeRefreshTokens();
    await expect(h.service.request(id, user, signal())).rejects.toMatchObject({
      code: 'AUTH_FAILED',
      data: { reason: 'expired' },
    });
    expect(h.service.list()[0]?.state).toBe('expired');
  });
});

describe('one kind per host', () => {
  it('refuses a sign-in whose host another kind took while it was being saved', async () => {
    let hold: (() => void) | null = null;
    const held = new Promise<void>((resolve) => (hold = resolve));
    let pause = false;
    const secrets: AccountsDeps['secrets'] = {
      encrypt: async (plaintext) => {
        if (pause) await held;
        return testSecrets.encrypt(plaintext);
      },
      decrypt: (sealed) => testSecrets.decrypt(sealed),
    };
    h = await harness({ secrets });
    pause = true;
    const adding = h.service.addToken({ kind: 'gitlab', token: 'glpat-ana' });
    await until(() => h.gitlab.requests.some((r) => r.path === '/personal_access_tokens/self'));
    await new Promise((resolve) => setTimeout(resolve, 5));
    // Meanwhile a GitHub sign-in to gitlab.com was saved.
    h.store.accounts.put({
      id: 'acc-other',
      kind: 'github',
      host: 'gitlab.com',
      login: 'ana',
      name: null,
      auth: 'token',
      clientId: null,
      accessExpiresAt: null,
      refreshExpiresAt: null,
      state: 'ok',
      createdAt: new Date().toISOString(),
    });
    hold!();

    await expect(adding).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'hostKindTaken' } });
    expect(h.service.list().map((a) => a.kind)).toEqual(['github']);
  });
});

describe('tokens in errors', () => {
  it('keeps the exact token sent out of an error, even one with no known prefix', async () => {
    h = await harness();
    const id = await signIn(h, { kind: 'gitlab' });
    const token = (await secret(id, 'accessToken'))!;
    expect(token).not.toMatch(/^gl(?:pat|oas|rt)-/);
    h.gitlab.respondNext({ path: '/user' }, { status: 403, body: { message: `token ${token} may not` } });

    const error = await h.service.request(id, user, signal()).catch((e: unknown) => e);

    expect(JSON.stringify(error)).toContain('may not');
    expect(JSON.stringify(error)).not.toContain(token);
  });
});

describe('replacing and signing out', () => {
  it('revokes the old OAuth token when a new sign-in replaces it, but never a pasted one', async () => {
    h = await harness();
    const first = await signIn(h, { kind: 'gitlab' });
    const old = (await secret(first, 'accessToken'))!;
    await signIn(h, { kind: 'gitlab' });
    await until(() => oauth('/oauth/revoke').length === 1);
    expect(oauth('/oauth/revoke')[0]?.body).toEqual({ token: '<redacted>', client_id: 'gl.test' });
    await expect.poll(async () => (await asUser(old)).status).toBe(401);

    // A pasted token replacing the OAuth sign-in revokes that one; replaced in turn, it is never revoked itself.
    await h.service.addToken({ kind: 'gitlab', token: 'glpat-ana' });
    await expect.poll(() => oauth('/oauth/revoke').length).toBe(2);
    await h.service.addToken({ kind: 'gitlab', token: 'glpat-ana-2' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(oauth('/oauth/revoke')).toHaveLength(2);
  });

  it('signs out once, however often it is asked, and refreshes nothing while it revokes', async () => {
    h = await harness();
    const id = await signIn(h, { kind: 'gitlab' });
    const release = h.gitlab.holdNext('/oauth/revoke');
    const first = h.service.remove(id);
    const second = h.service.remove(id);
    await until(() => oauth('/oauth/revoke').length === 1);

    h.gitlab.expireAccessTokens();
    await expect(h.service.request(id, user, signal())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(refreshes()).toHaveLength(0);
    release();

    await Promise.all([first, second]);
    expect(oauth('/oauth/revoke')).toHaveLength(1);
    expect(h.broadcasts.filter((b) => (b.payload as { reason?: string }).reason === 'removed')).toHaveLength(
      1,
    );
    expect(h.service.list()).toEqual([]);
  });
});

describe('the device grant’s error', () => {
  it('passes on a short error code, and nothing of a long or odd one', async () => {
    h = await harness();
    const end = async (error: string) => {
      h.gitlab.respondNext({ path: '/oauth/token' }, { status: 400, body: { error } });
      const flow = await h.service.startSignIn({ kind: 'gitlab' }, h.origin);
      expect((await settled(h, flow.flowId)).state).toBe('failed');
      const routed = h.routed.map((r) => r.payload as { flowId: string; error?: { detail?: string } });
      return routed.find((p) => p.flowId === flow.flowId && p.error !== undefined)?.error?.detail;
    };
    expect(await end('server_error')).toBe('server_error');
    expect(await end('x'.repeat(5000))).toBeUndefined();
    expect(await end('<script>alert(1)</script>')).toBeUndefined();
  });
});

describe('scopes', () => {
  it('refuses a pasted token without the api scope, which can’t sign off', async () => {
    h = await harness();
    await expect(h.service.addToken({ kind: 'gitlab', token: 'glpat-read-only' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.stringContaining('api') as string,
    });
    expect(h.service.list()).toEqual([]);
  });
});

describe('a 401 from a write', () => {
  it('signs nobody out while the token still reads who it is (#358 B2)', async () => {
    h = await harness();
    const account = await h.service.addToken({ kind: 'gitlab', token: 'glpat-ana' });
    h.gitlab.respondNext(
      { method: 'POST', path: '/projects/7/merge_requests/12/approve' },
      { status: 401, body: {} },
    );
    await expect(
      h.service.request(
        account.id,
        { method: 'POST', path: '/projects/7/merge_requests/12/approve', body: {}, reason: 'api' },
        signal(),
      ),
    ).rejects.toMatchObject({ code: 'REMOTE_FORBIDDEN' });
    expect(h.service.list()[0]?.state).toBe('ok');
  });
});
