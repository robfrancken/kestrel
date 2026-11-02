import { suiteError, type ConnectionConfig } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTokenProvider, type TokenMinter } from '#core/auth/tokens';
import { seal, unseal } from '#core/runtime/sealed';

// WP 5.19 §3.5 (approval change 4): the token provider, over stub minters and a fake clock. A token is reused while it
// has more than its margin left, minted once for concurrent callers, and never handed to a connection whose host, user
// or identity changed. `watch` refreshes it before it expires; `forget` drops it.

const RDS = {
  id: 'c1',
  engine: 'postgres',
  host: 'db.abc.eu-west-1.rds.amazonaws.com',
  port: 5432,
  user: 'iam_user',
  auth: { kind: 'awsRdsIam', accessKeyId: null, profile: 'dev', region: 'eu-west-1' },
} as unknown as ConnectionConfig;
const ENTRA = {
  ...RDS,
  id: 'c2',
  auth: { kind: 'azureEntra', tenantId: 'Contoso.COM', clientId: null, method: 'default' },
} as unknown as ConnectionConfig;
const ctx = () => ({ origin: null, signal: new AbortController().signal });
const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };

let minted = 0;
let ttlMs = 900_000;
let failNext: Error | null = null;
const stub: TokenMinter = (config) => {
  minted++;
  if (failNext) return Promise.reject(failNext);
  return Promise.resolve({ value: seal(`token-${minted}-${config.user}`)!, expiresAt: Date.now() + ttlMs });
};
const provider = (mint: Partial<Record<'awsRdsIam' | 'azureEntra', TokenMinter>> = {}) =>
  createTokenProvider({ mint: { awsRdsIam: stub, azureEntra: stub, ...mint }, logger });
const valueOf = async (p: ReturnType<typeof provider>, config = RDS) =>
  unseal((await p.token(config, ctx())).value);

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-11-03T12:00:00Z') });
  minted = 0;
  ttlMs = 900_000;
  failNext = null;
  logger.warn.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('createTokenProvider', () => {
  it('mints on the first call and reuses the token on the second', async () => {
    const p = provider();
    expect(await valueOf(p)).toBe('token-1-iam_user');
    expect(await valueOf(p)).toBe('token-1-iam_user');
    expect(minted).toBe(1);
    const token = await p.token(RDS, ctx());
    expect(token.kind).toBe('awsRdsIam');
    expect(JSON.stringify(token)).not.toContain('token-1');
  });

  it('mints again once less than the margin is left: a third of a 6 s token is 2 s', async () => {
    ttlMs = 6_000;
    const p = provider();
    await p.token(RDS, ctx());
    vi.setSystemTime(Date.now() + 3_900);
    await p.token(RDS, ctx());
    expect(minted).toBe(1);
    vi.setSystemTime(Date.now() + 600);
    expect(await valueOf(p)).toBe('token-2-iam_user');
  });

  it('caps the margin at 5 minutes for a long token', async () => {
    ttlMs = 60 * 60_000;
    const p = provider();
    await p.token(RDS, ctx());
    vi.setSystemTime(Date.now() + 54 * 60_000);
    await p.token(RDS, ctx());
    expect(minted).toBe(1);
    vi.setSystemTime(Date.now() + 61_000);
    await p.token(RDS, ctx());
    expect(minted).toBe(2);
  });

  it('mints once for concurrent calls', async () => {
    const p = provider();
    const [a, b] = await Promise.all([p.token(RDS, ctx()), p.token(RDS, ctx())]);
    expect(minted).toBe(1);
    expect(unseal(a.value)).toBe(unseal(b.value));
  });

  it('never hands a token to another host, port, user, profile, region or access key, and mints anew', async () => {
    const p = provider();
    await p.token(RDS, ctx());
    const changes = [
      { host: 'other.rds.amazonaws.com' },
      { port: 5433 },
      { user: 'someone_else' },
      { auth: { ...RDS.auth, profile: 'prod' } },
      { auth: { ...RDS.auth, region: 'us-east-1' } },
      { auth: { ...RDS.auth, accessKeyId: 'AKIAIOSFODNN7EXAMPLE' } },
    ];
    for (const change of changes) {
      const before = minted;
      await p.token({ ...RDS, ...change } as ConnectionConfig, ctx());
      expect(minted, JSON.stringify(change)).toBe(before + 1);
    }
  });

  it('keys an Entra token by the lowercased tenant, the client and the method (review of #512, 5)', async () => {
    const p = provider();
    await p.token(ENTRA, ctx());
    await p.token({ ...ENTRA, auth: { ...ENTRA.auth, tenantId: 'contoso.com' } } as ConnectionConfig, ctx());
    expect(minted).toBe(1);
    await p.token(
      {
        ...ENTRA,
        auth: { ...ENTRA.auth, clientId: '99999999-8888-7777-6666-555555555555' },
      } as ConnectionConfig,
      ctx(),
    );
    expect(minted).toBe(2);
    await p.token({ ...ENTRA, auth: { ...ENTRA.auth, method: 'clientSecret' } } as ConnectionConfig, ctx());
    expect(minted).toBe(3);
  });

  it('mints anew after invalidate', async () => {
    const p = provider();
    await p.token(RDS, ctx());
    p.invalidate(RDS.id);
    expect(await valueOf(p)).toBe('token-2-iam_user');
  });

  it('refreshes at expiresAt minus twice the margin with no call, while watched (review of #514, 5)', async () => {
    const p = provider();
    await p.token(RDS, ctx());
    const stop = p.watch(RDS.id, RDS);
    await vi.advanceTimersByTimeAsync(900_000 - 2 * 300_000 - 1);
    expect(minted).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(minted).toBe(2);
    expect(await valueOf(p)).toBe('token-2-iam_user');
    stop();
    await vi.advanceTimersByTimeAsync(900_000);
    expect(minted).toBe(2);
  });

  it('clears the timer and the token on forget', async () => {
    const p = provider();
    await p.token(RDS, ctx());
    p.watch(RDS.id, RDS);
    p.forget(RDS.id);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(900_000);
    expect(minted).toBe(1);
    await p.token(RDS, ctx());
    expect(minted).toBe(2);
  });

  it('logs a failed background refresh by its reason only; the token in hand still serves, then a call mints itself', async () => {
    const p = provider();
    await p.token(RDS, ctx());
    p.watch(RDS.id, RDS);
    failNext = suiteError('TOOL_FAILED', 'aws said token-secret-canary', {
      data: { reason: 'signInExpired' },
    });
    await vi.advanceTimersByTimeAsync(300_000);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('canary');
    expect(JSON.stringify(logger.warn.mock.calls)).toContain('signInExpired');
    expect(await valueOf(p)).toBe('token-1-iam_user');
    await vi.advanceTimersByTimeAsync(301_000);
    await expect(p.token(RDS, ctx())).rejects.toMatchObject({ code: 'TOOL_FAILED' });
  });

  it('keys by the engine too (review of #514, 2)', async () => {
    const p = provider();
    await p.token(RDS, ctx());
    await p.token({ ...RDS, engine: 'mysql' }, ctx());
    expect(minted).toBe(2);
  });

  it('clamps what a minter claims to (now, now + 24 h], else 15 minutes (review of #514, 4)', async () => {
    for (const claimed of [Date.now() - 1000, Date.now() + 48 * 3_600_000]) {
      const p = provider({ awsRdsIam: () => Promise.resolve({ value: seal('x')!, expiresAt: claimed }) });
      expect((await p.token(RDS, ctx())).expiresAt).toBe(Date.now() + 15 * 60_000);
    }
  });

  it('waits at least 30 s before a refresh (review of #514, 4)', async () => {
    ttlMs = 6_000;
    const p = provider();
    await p.token(RDS, ctx());
    p.watch(RDS.id, RDS);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(minted).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(minted).toBe(2);
  });

  it('keeps a minter that throws synchronously from escaping the refresh timer (review of #514, 3)', async () => {
    let calls = 0;
    const throwing: TokenMinter = () => {
      if (++calls > 1) throw new Error('synchronous');
      return Promise.resolve({ value: seal('first')!, expiresAt: Date.now() + ttlMs });
    };
    const p = provider({ awsRdsIam: throwing });
    await p.token(RDS, ctx());
    p.watch(RDS.id, RDS);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('hands out the token in hand while a refresh runs, and a call that needs a new one mints its own (review of #514, 5)', async () => {
    ttlMs = 60_000;
    const releases: (() => void)[] = [];
    let count = 0;
    const slow: TokenMinter = () => {
      count++;
      if (count === 1) return Promise.resolve({ value: seal('first')!, expiresAt: Date.now() + ttlMs });
      const mine = count;
      return new Promise((resolve) => {
        releases.push(() => resolve({ value: seal(`minted-${mine}`)!, expiresAt: Date.now() + ttlMs }));
      });
    };
    const p = provider({ awsRdsIam: slow });
    await p.token(RDS, ctx());
    p.watch(RDS.id, RDS);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(count).toBe(2);
    // The refresh is still out: 30 s left is more than the 20 s margin, so the token in hand serves at once.
    expect(unseal((await p.token(RDS, ctx())).value)).toBe('first');
    // Past the margin, a call mints its own instead of waiting on the background one.
    vi.setSystemTime(Date.now() + 15_000);
    const own = p.token(RDS, ctx());
    await vi.advanceTimersByTimeAsync(0);
    expect(count).toBe(3);
    releases[1]?.();
    expect(unseal((await own).value)).toBe('minted-3');
    releases[0]?.();
  });

  it('stops waiting when a caller cancels, while the mint goes on for the others', async () => {
    let release: () => void = () => undefined;
    const slow: TokenMinter = () =>
      new Promise((resolve) => {
        release = () => resolve({ value: seal('slow')!, expiresAt: Date.now() + ttlMs });
      });
    const p = provider({ awsRdsIam: slow });
    const cancel = new AbortController();
    const one = p.token(RDS, { origin: null, signal: cancel.signal });
    const two = p.token(RDS, ctx());
    cancel.abort();
    await expect(one).rejects.toMatchObject({ code: 'CANCELLED' });
    release();
    expect(unseal((await two).value)).toBe('slow');
  });

  it('refuses a sign-in it has no minter for', async () => {
    const p = createTokenProvider({ mint: { awsRdsIam: stub }, logger });
    await expect(p.token(ENTRA, ctx())).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    const gcp = {
      ...RDS,
      auth: { kind: 'gcpCloudSqlIam', instance: 'p:r:i', ipType: 'public' },
    } as unknown as ConnectionConfig;
    await expect(p.token(gcp, ctx())).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });
});
