import net from 'node:net';

import { brand } from '@suite/brand';
import type { ConnectParams } from '@suite/driver-api';
import pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';

import { postgresDescriptor } from '../src/descriptor';
import type { PostgresSession } from '../src/session';
import { connect, scalar, SERVERS, tlsFile, type Server } from './support';

const open: PostgresSession[] = [];
const track = async (session: Promise<PostgresSession>): Promise<PostgresSession> => {
  const s = await session;
  open.push(s);
  return s;
};
afterEach(async () => {
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
});

const ssl = (
  mode: ConnectParams['ssl']['mode'],
  extra: Partial<ConnectParams['ssl']> = {},
): ConnectParams['ssl'] => ({
  mode,
  ca: null,
  cert: null,
  key: null,
  servername: null,
  ...extra,
});

describe.each(SERVERS)('connect to $label', (server: Server) => {
  it('connects and describes the server', async () => {
    const session = await track(connect(server));
    expect(session.server.version).toMatch(/^PostgreSQL \d+/);
    expect(session.server.versionNumber).toBeGreaterThanOrEqual(server.label === 'pg14' ? 140000 : 180000);
    expect(session.backendId).toMatch(/^\d+$/);
    expect(session.isAlive()).toBe(true);
    expect(await session.currentDatabase()).toBe('postgres');
    expect(await session.currentSchema()).toBe('public');
    expect(session.standardStrings).toBe(true);
    expect(postgresDescriptor.createDialect(session.server).literal('a\\b')).toBe("E'a\\\\b'");
    expect(String(await scalar(session, 'SELECT pg_backend_pid()'))).toBe(session.backendId);
  });

  it('reports the application name it was given', async () => {
    const session = await track(connect(server));
    expect(await scalar(session, `SELECT current_setting('application_name')`)).toBe(brand.name);
  });

  it('keeps the global pg type parsers untouched', async () => {
    const numeric: unknown = pg.types.getTypeParser(1700);
    const timestamptz: unknown = pg.types.getTypeParser(1184);
    const session = await track(connect(server));
    expect(await scalar(session, `SELECT '1.50'::numeric`)).toBe('1.50');
    expect(pg.types.getTypeParser(1700)).toBe(numeric);
    expect(pg.types.getTypeParser(1184)).toBe(timestamptz);
  });

  it('opens read-only sessions', async () => {
    const session = await track(connect(server, { readOnly: true }));
    expect(await scalar(session, `SHOW default_transaction_read_only`)).toBe('on');
  });

  it('applies search_path, time zone and statement timeout', async () => {
    const session = await track(
      connect(server, {
        options: { search_path: 'pg_catalog, public', timezone: 'Asia/Tokyo' },
        statementTimeoutMs: 1234,
      }),
    );
    expect(await scalar(session, 'SHOW search_path')).toBe('pg_catalog, public');
    expect(await scalar(session, 'SHOW TimeZone')).toBe('Asia/Tokyo');
    expect(await scalar(session, 'SHOW statement_timeout')).toBe('1234ms');
  });

  it('sets the search path for a schema', async () => {
    const session = await track(connect(server));
    await session.setSchema('pg_catalog');
    expect(await session.currentSchema()).toBe('pg_catalog');
  });

  it('closes', async () => {
    const session = await connect(server);
    await session.close();
    expect(session.isAlive()).toBe(false);
  });

  it('maps a wrong password to AUTH_FAILED without echoing it', async () => {
    const error: unknown = await connect(server, { password: 'wrong-password-xyz' }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'AUTH_FAILED', engineCode: '28P01' });
    expect(JSON.stringify(error)).not.toContain('wrong-password-xyz');
  });

  it('maps an unknown database to DATABASE_NOT_FOUND', async () => {
    await expect(connect(server, { database: 'suite_no_such_database' })).rejects.toMatchObject({
      code: 'DATABASE_NOT_FOUND',
    });
  });

  it('maps a closed port to CONNECTION_REFUSED', async () => {
    await expect(connect(server, { port: 1 })).rejects.toMatchObject({
      code: 'CONNECTION_REFUSED',
      retryable: true,
    });
  });

  it('cancels connecting when the signal aborts', async () => {
    const { connectPostgres } = await import('../src/connect');
    const { paramsFor } = await import('./support');
    const controller = new AbortController();
    controller.abort();
    await expect(connectPostgres(paramsFor(server), controller.signal)).rejects.toMatchObject({
      code: 'CANCELLED',
    });
  });
});

const usesTls = (session: PostgresSession) =>
  scalar(session, 'SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()');

describe('TLS modes', () => {
  const pg18 = SERVERS.find((s) => s.label === 'pg18');
  const pg14 = SERVERS.find((s) => s.label === 'pg14');
  if (!pg18 || !pg14) throw new Error('pg14 and pg18 must be in the test environment');

  it('disable connects without TLS', async () => {
    expect(await usesTls(await track(connect(pg18, { ssl: ssl('disable') })))).toBe('f');
  });

  it('prefer uses TLS when the server has it, and falls back to plain when it does not', async () => {
    expect(await usesTls(await track(connect(pg18, { ssl: ssl('prefer') })))).toBe('t');
    expect(await usesTls(await track(connect(pg14, { ssl: ssl('prefer') })))).toBe('f');
  });

  it('require uses TLS without checking the certificate, and fails without server TLS', async () => {
    expect(
      await usesTls(await track(connect(pg18, { ssl: ssl('require', { ca: tlsFile('other-ca.crt') }) }))),
    ).toBe('t');
    await expect(connect(pg14, { ssl: ssl('require') })).rejects.toMatchObject({ code: 'TLS_ERROR' });
  });

  it('verify-ca checks the CA but not the host name', async () => {
    const session = await track(
      connect(pg18, { ssl: ssl('verify-ca', { ca: tlsFile('ca.crt'), servername: 'wrong.example' }) }),
    );
    expect(await usesTls(session)).toBe('t');
    await expect(
      connect(pg18, { ssl: ssl('verify-ca', { ca: tlsFile('other-ca.crt') }) }),
    ).rejects.toMatchObject({
      code: 'TLS_ERROR',
    });
  });

  it('verify-full checks the CA and the host name', async () => {
    expect(
      await usesTls(await track(connect(pg18, { ssl: ssl('verify-full', { ca: tlsFile('ca.crt') }) }))),
    ).toBe('t');
    expect(
      await usesTls(
        await track(
          connect(
            { ...pg18, host: 'localhost' },
            { host: 'localhost', ssl: ssl('verify-full', { ca: tlsFile('ca.crt') }) },
          ),
        ),
      ),
    ).toBe('t');
    await expect(
      connect(pg18, { ssl: ssl('verify-full', { ca: tlsFile('other-ca.crt') }) }),
    ).rejects.toMatchObject({
      code: 'TLS_ERROR',
    });
    await expect(
      connect(pg18, { ssl: ssl('verify-full', { ca: tlsFile('ca.crt'), servername: 'wrong.example' }) }),
    ).rejects.toMatchObject({ code: 'TLS_ERROR' });
  });
});

describe('a socket factory (suite principles §3.2)', () => {
  const pg18 = SERVERS.find((s) => s.label === 'pg18');
  const pg14 = SERVERS.find((s) => s.label === 'pg14');
  if (!pg18 || !pg14) throw new Error('pg14 and pg18 must be in the test environment');
  const counting = () => {
    const made: net.Socket[] = [];
    const socketFactory = () => {
      const socket = new net.Socket();
      made.push(socket);
      return socket;
    };
    return { made, socketFactory };
  };

  it('connects through it, with verify-full TLS over the same socket', async () => {
    const { made, socketFactory } = counting();
    const session = await track(
      connect(pg18, { socketFactory, ssl: ssl('verify-full', { ca: tlsFile('ca.crt') }) }),
    );
    expect(await usesTls(session)).toBe('t');
    expect(made).toHaveLength(1);
  });

  it('takes a second socket from it when prefer falls back to plain', async () => {
    const { made, socketFactory } = counting();
    expect(await usesTls(await track(connect(pg14, { socketFactory, ssl: ssl('prefer') })))).toBe('f');
    expect(made).toHaveLength(2);
  });
});

describe('a closed session', () => {
  const server = SERVERS[0];
  if (!server) throw new Error('no Postgres server in the test environment');

  it('rejects currentSchema and setSchema with a SuiteError', async () => {
    const session = await connect(server);
    await session.close();
    await expect(session.currentSchema()).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
    await expect(session.setSchema('public')).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
  });
});
