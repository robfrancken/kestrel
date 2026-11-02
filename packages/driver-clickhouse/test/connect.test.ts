import { describe, expect, it } from 'vitest';

import { connectClickhouse, versionNumberOf } from '../src/connect';
import { TUNNEL_PORT_HINT } from '../src/errors';
import { fakeClickhouse } from './support/fake-clickhouse';
import { params, PASSWORD, signal, ssl } from './support/params';

// Plan §2.5: connect asks for the version, the zone and the profile's readonly with no settings at all, then for the
// table functions that reach outside, with readonly = 2, which also shows whether readonly can be set.

const OUTSIDE_SQL = 'SELECT name FROM system.table_functions WHERE allow_readonly = 0 FORMAT JSONCompact';

describe('connectClickhouse', () => {
  it('sends the probe with no settings at all, then the outside functions with readonly = 2', async () => {
    const fake = fakeClickhouse({ outside: ['url', 'S3', 'remote'] });
    const session = await connectClickhouse(params({ fetch: fake.fetch }), signal());
    expect(fake.calls.map((c) => c.sql)).toEqual([
      "SELECT version(), timezone(), getSetting('readonly'), currentUser(), currentDatabase() FORMAT JSONCompact",
      OUTSIDE_SQL,
    ]);
    expect(fake.calls[0]?.settings).toEqual({});
    expect(fake.calls[1]?.settings).toEqual({ readonly: '2' });
    expect(session.server).toEqual({
      version: '26.8.36.3',
      versionNumber: 260836,
      flavor: null,
      managed: null,
    });
    expect([...session.state.outsideFunctions]).toEqual(['url', 's3', 'remote']);
    expect(session.state).toMatchObject({
      database: 'default',
      readOnly: false,
      profileReadOnly: 0,
      readsAtReadonly: true,
    });
    expect(session.isAlive()).toBe(true);
    expect(session.transactionState()).toBe('idle');
    await session.close();
    expect(session.isAlive()).toBe(false);
  });

  it('sends the database with the probe when the connection names one', async () => {
    const fake = fakeClickhouse();
    const session = await connectClickhouse(params({ fetch: fake.fetch, database: 'analytics' }), signal());
    expect(fake.calls[0]?.settings).toEqual({ database: 'analytics' });
    await expect(session.currentDatabase()).resolves.toBe('analytics');
    await expect(session.currentSchema()).resolves.toBeNull();
  });

  it('needs ClickHouse 25.3 or later', async () => {
    const old = fakeClickhouse({ version: '25.2.1.1' });
    await expect(connectClickhouse(params({ fetch: old.fetch }), signal())).rejects.toMatchObject({
      code: 'UNSUPPORTED',
      message: 'ClickHouse 25.3 or later is needed.',
    });
    expect(old.calls).toHaveLength(1);
    const oldest = fakeClickhouse({ version: '25.3.1.1' });
    const session = await connectClickhouse(params({ fetch: oldest.fetch }), signal());
    expect(session.server.versionNumber).toBe(250301);
    expect(versionNumberOf('26.8.136.3')).toBe(260899);
  });

  it('refuses a readonly = 1 user, with the hint to use readonly = 2', async () => {
    const fake = fakeClickhouse({ readonly: 1 });
    await expect(connectClickhouse(params({ fetch: fake.fetch }), signal())).rejects.toMatchObject({
      code: 'UNSUPPORTED',
      hint: 'Use a user with readonly = 2, which is read-only too.',
    });
    expect(fake.calls).toHaveLength(1);
  });

  it('makes a readonly = 2 user’s session read-only, and never sends readonly for it', async () => {
    const fake = fakeClickhouse({ readonly: 2 });
    const session = await connectClickhouse(params({ fetch: fake.fetch }), signal());
    expect(session.state).toMatchObject({ readOnly: true, profileReadOnly: 2, readsAtReadonly: true });
    await session.execute('SELECT 1', {
      signal: signal(),
      batchSize: 10,
      onColumns: () => undefined,
      onRows: () => Promise.resolve(),
    });
    for (const call of fake.calls) expect(call.settings).not.toHaveProperty('readonly');
  });

  it('falls back when the profile’s constraints forbid readonly, and says so once', async () => {
    let refused = false;
    const constrained = fakeClickhouse({
      answer: (call) =>
        call.sql === OUTSIDE_SQL && call.settings.readonly === '2' && !refused
          ? ((refused = true),
            {
              error: {
                code: 452,
                message: 'Setting readonly should not be changed',
                type: 'SETTING_CONSTRAINT_VIOLATION',
              },
            })
          : null,
    });
    const session = await connectClickhouse(params({ fetch: constrained.fetch }), signal());
    expect(constrained.calls.map((c) => [c.sql, c.settings.readonly])).toEqual([
      [expect.stringContaining('SELECT version()'), undefined],
      [OUTSIDE_SQL, '2'],
      [OUTSIDE_SQL, undefined],
    ]);
    expect(session.state.readsAtReadonly).toBe(false);
    const notices: string[] = [];
    const opts = {
      signal: signal(),
      batchSize: 10,
      onColumns: () => undefined,
      onRows: () => Promise.resolve(),
      onNotice: (n: string) => void notices.push(n),
    };
    await session.execute('SELECT 1', opts);
    await session.execute('SELECT 1', opts);
    expect(notices).toEqual([
      'This ClickHouse user’s settings constraints don’t allow readonly; reads run without it.',
    ]);
    expect(constrained.calls.at(-1)?.settings).not.toHaveProperty('readonly');
  });

  it('refuses a connect answer past 4 MiB: chFetch caps lines, not answers', async () => {
    const fake = fakeClickhouse();
    fake.replyNext({ chunks: Array.from({ length: 5 }, () => `${' '.repeat(1024 * 1024 - 1)}\n`) });
    await expect(connectClickhouse(params({ fetch: fake.fetch }), signal())).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      message: 'The server’s answer couldn’t be read.',
    });
  });

  it('marks a ClickHouse Cloud host', async () => {
    const fake = fakeClickhouse();
    const session = await connectClickhouse(
      params({
        fetch: fake.fetch,
        host: 'abc.eu-west-1.aws.clickhouse.cloud',
        ssl: ssl('verify-full', 'abc.eu-west-1.aws.clickhouse.cloud'),
      }),
      signal(),
    );
    expect(session.server.flavor).toBe('cloud');
  });

  it('is CANCELLED when its signal aborts during the probe', async () => {
    const fake = fakeClickhouse({ answer: () => ({ hang: true }) });
    const controller = new AbortController();
    const connecting = connectClickhouse(params({ fetch: fake.fetch }), controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    await expect(connecting).rejects.toMatchObject({ code: 'CANCELLED' });
  });

  it('is CONNECTION_TIMEOUT when the server doesn’t answer in time', async () => {
    const fake = fakeClickhouse({ answer: () => ({ hang: true }) });
    await expect(
      connectClickhouse(params({ fetch: fake.fetch, connectTimeoutMs: 20 }), signal()),
    ).rejects.toMatchObject({ code: 'CONNECTION_TIMEOUT' });
  });

  it('maps a failed login, and never names the password', async () => {
    const fake = fakeClickhouse();
    fake.replyNext({
      error: {
        code: 516,
        message: `suite: Authentication failed: password ${PASSWORD} is incorrect`,
        status: 403,
        type: 'AUTHENTICATION_FAILED',
      },
    });
    const error = await connectClickhouse(params({ fetch: fake.fetch }), signal()).then(
      () => null,
      (e: unknown) => e as { code: string; message: string },
    );
    expect(error?.code).toBe('AUTH_FAILED');
    expect(JSON.stringify(error) + error?.message).not.toContain(PASSWORD);
  });

  it('hints at the HTTP port when a tunnelled connect is reset (Review Focus 5)', async () => {
    const reset = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    const tunnel = fakeClickhouse({ answer: () => ({ reject: reset }) });
    await expect(
      connectClickhouse(
        params({ fetch: tunnel.fetch, host: '127.0.0.1', port: 40123, ssl: ssl('disable') }),
        signal(),
      ),
    ).rejects.toMatchObject({ code: 'CONNECTION_REFUSED', hint: TUNNEL_PORT_HINT });
    const direct = fakeClickhouse({ answer: () => ({ reject: reset }) });
    const error = await connectClickhouse(params({ fetch: direct.fetch }), signal()).then(
      () => null,
      (e: unknown) => e as { code: string; hint?: string },
    );
    expect(error?.code).toBe('CONNECTION_REFUSED');
    expect(error?.hint).toBeUndefined();
  });

  it('refuses before any request: TLS through a tunnel, plain HTTP off this computer, a bad settings line', async () => {
    const fake = fakeClickhouse();
    for (const [overrides, code] of [
      [{ host: '127.0.0.1', port: 40123, ssl: ssl('prefer', 'db.example.test') }, 'UNSUPPORTED'],
      [{ host: '127.0.0.1', port: 40123, ssl: ssl('verify-full', 'db.example.test') }, 'UNSUPPORTED'],
      [{ ssl: ssl('disable') }, 'INVALID_INPUT'],
      [{ options: { settings: 'readonly=0' } }, 'INVALID_INPUT'],
    ] as const)
      await expect(
        connectClickhouse(params({ fetch: fake.fetch, ...overrides }), signal()),
      ).rejects.toMatchObject({
        code,
      });
    expect(fake.calls).toHaveLength(0);
  });

  it('connects through a tunnel with disable, as plain HTTP to its local end', async () => {
    const fake = fakeClickhouse();
    await connectClickhouse(
      params({ fetch: fake.fetch, host: '127.0.0.1', port: 40123, ssl: ssl('disable') }),
      signal(),
    );
    expect(fake.calls[0]?.url.origin).toBe('http://127.0.0.1:40123');
  });
});
