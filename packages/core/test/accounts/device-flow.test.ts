import { afterEach, describe, expect, it } from 'vitest';

import { harness, origin, settled, signIn, signInStates, type Harness } from './helpers';

// Review design §3.2: the device flow against the fake GitHub. The code the user types is shown; the device code
// stays in the core.

let h: Harness;
afterEach(async () => h.close());

describe('the device flow', () => {
  it('shows the user code, polls once approved, and saves the account', async () => {
    h = await harness();
    const flow = await h.service.startSignIn({ kind: 'github' }, h.origin);
    expect(flow).toMatchObject({
      userCode: 'WDJB-MJHT',
      verificationUri: `${h.fake.url}/login/device`,
      intervalSeconds: 1,
    });
    const end = await settled(h, flow.flowId);
    expect(end.state).toBe('done');
    expect(signInStates(h, flow.flowId).map((s) => s.state)).toEqual(['waiting', 'done']);
    expect(h.routed.every((r) => r.origin === h.origin)).toBe(true);
    expect(h.service.list()).toEqual([
      expect.objectContaining({
        id: end.accountId,
        login: 'ana',
        host: 'github.com',
        auth: 'app',
        state: 'ok',
      }),
    ]);
    expect(h.broadcasts).toEqual([
      { event: 'accounts.changed', payload: { accountId: end.accountId, reason: 'created' } },
    ]);
    const everything = JSON.stringify([h.routed, h.broadcasts, h.logs, flow]);
    expect(everything).not.toMatch(/dc_\d+|ghu_fake|ghr_fake/);
  });

  it('waits five seconds longer after slow_down', async () => {
    h = await harness();
    const flow = await h.service.startSignIn({ kind: 'github', clientId: 'Iv1.slow' }, h.origin);
    expect((await settled(h, flow.flowId)).state).toBe('done');
    expect(signInStates(h, flow.flowId).map((s) => s.state)).toEqual(['waiting', 'slowDown', 'done']);
    expect(h.sleeps).toEqual([1000, 6000]);
  });

  it('never waits less after slow_down, whatever interval GitHub then names', async () => {
    h = await harness();
    h.fake.respondNext(
      { method: 'POST', path: '/login/oauth/access_token' },
      { status: 200, body: { error: 'slow_down', interval: 0 } },
    );
    const flow = await h.service.startSignIn({ kind: 'github' }, h.origin);
    expect((await settled(h, flow.flowId)).state).toBe('done');
    expect(h.sleeps).toEqual([1000, 6000]);
  });

  it('refuses a verification page that is not on the host, and polls nothing', async () => {
    h = await harness();
    h.fake.respondNext(
      { method: 'POST', path: '/login/device/code' },
      {
        status: 200,
        body: {
          device_code: 'dc_evil',
          user_code: 'WDJB-MJHT',
          verification_uri: 'https://github.com.evil.example/login/device',
          expires_in: 900,
          interval: 1,
        },
      },
    );
    await expect(h.service.startSignIn({ kind: 'github' }, h.origin)).rejects.toMatchObject({
      code: 'IO_ERROR',
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.fake.requests.filter((r) => r.path === '/login/oauth/access_token')).toEqual([]);
  });

  it('stops a sign-in whose window goes away while it starts', async () => {
    h = await harness();
    const started = h.service.startSignIn({ kind: 'github' }, h.origin);
    h.service.releaseOrigin(h.origin);
    await expect(started).rejects.toMatchObject({ code: 'CANCELLED' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.fake.requests.filter((r) => r.path === '/login/oauth/access_token')).toEqual([]);
    expect(h.routed).toEqual([]);
    expect(h.service.list()).toEqual([]);
  });

  it.each([
    ['Iv1.denied', 'denied'],
    ['Iv1.expired', 'expired'],
  ])('ends %s as %s and saves nothing', async (clientId, state) => {
    h = await harness();
    const flow = await h.service.startSignIn({ kind: 'github', clientId }, h.origin);
    expect((await settled(h, flow.flowId)).state).toBe(state);
    expect(h.service.list()).toEqual([]);
  });

  it('ends as expired once the code runs out, without asking again', async () => {
    let clock = Date.parse('2026-10-21T10:00:00Z');
    h = await harness({
      now: () => new Date(clock),
      sleep: () => {
        clock += 16 * 60_000;
        return Promise.resolve();
      },
    });
    const flow = await h.service.startSignIn({ kind: 'github', clientId: 'Iv1.pending' }, h.origin);
    expect((await settled(h, flow.flowId)).state).toBe('expired');
    expect(h.fake.requests.filter((r) => r.path === '/login/oauth/access_token')).toEqual([]);
  });

  it('reports a failure with its error when GitHub fails while polling', async () => {
    h = await harness();
    h.fake.respondNext(
      { method: 'POST', path: '/login/oauth/access_token' },
      { status: 502, body: { message: 'Bad gateway' } },
    );
    const flow = await h.service.startSignIn({ kind: 'github' }, h.origin);
    const end = signInStates(h, (await settled(h, flow.flowId)) && flow.flowId).at(-1) as {
      state: string;
      error?: { code: string; detail?: string };
    };
    expect(end).toMatchObject({ state: 'failed', error: { code: 'IO_ERROR', detail: 'Bad gateway' } });
    expect(h.logs.some((l) => l.level === 'warn' && l.fields?.['code'] === 'IO_ERROR')).toBe(true);
  });

  it('cancels only from the window that started it, and stops polling', async () => {
    h = await harness();
    const flow = await h.service.startSignIn({ kind: 'github', clientId: 'Iv1.pending' }, h.origin);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(() => h.service.cancelSignIn(flow.flowId, origin('w2'))).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
    h.service.cancelSignIn(flow.flowId, h.origin);
    expect(() => h.service.cancelSignIn(flow.flowId, h.origin)).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    const polls = h.fake.requests.length;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(h.fake.requests).toHaveLength(polls);
    expect(signInStates(h, flow.flowId).map((s) => s.state)).not.toContain('done');
  });

  it("ends a window's sign-ins when it goes away", async () => {
    h = await harness();
    const flow = await h.service.startSignIn({ kind: 'github', clientId: 'Iv1.pending' }, h.origin);
    h.service.releaseOrigin(h.origin);
    expect(() => h.service.cancelSignIn(flow.flowId, h.origin)).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
  });

  it('needs a client ID for an Enterprise host, which has no default App', async () => {
    h = await harness();
    await expect(
      h.service.startSignIn({ kind: 'github', host: 'github.acme.internal' }, h.origin),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'clientIdRequired' } });
  });

  it("names the App client ID a sign-in used, kept in memory or not, and none for a token (review's gate)", async () => {
    h = await harness();
    expect(h.service.appClientId(await signIn(h, { clientId: 'Iv1.custom' }))).toBe('Iv1.custom');
    expect(h.service.appClientId(await signIn(h, { memoryOnly: true }))).toBe('Iv1.test');
    const token = await h.service.addToken({ kind: 'github', token: 'ghp_pasted' });
    expect(h.service.appClientId(token.id)).toBeNull();
    expect(() => h.service.appClientId('nope')).toThrow(/not found/);
  });

  it('replaces the account for the same host when signing in again', async () => {
    h = await harness();
    const first = await signIn(h);
    const second = await signIn(h);
    expect(h.service.list().map((a) => a.id)).toEqual([second]);
    expect(h.broadcasts.map((b) => b.payload)).toContainEqual({ accountId: first, reason: 'removed' });
  });

  it('tells its listeners which accounts went away, replaced or removed', async () => {
    h = await harness();
    const removed: string[] = [];
    const stop = h.service.onRemoved((accountId) => removed.push(accountId));
    const first = await signIn(h);
    const second = await signIn(h);
    await h.service.remove(second);
    expect(removed).toEqual([first, second]);
    stop();
    await h.service.remove(await signIn(h));
    expect(removed).toHaveLength(2);
  });
});
