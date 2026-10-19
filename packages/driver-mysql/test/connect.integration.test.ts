import { randomBytes } from 'node:crypto';
import net from 'node:net';

import type { ConnectParams } from '@suite/driver-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMysql, type MysqlSession } from '../src/connect';
import {
  asRoot,
  MARIADB_SERVERS,
  MYSQL_SERVERS,
  params,
  SERVERS,
  TLS_SERVER,
  tlsFile,
  type TestServer,
} from './servers';

// WP 1.2 item 2 against the Docker servers: connect, server info, connection errors, auth plugins and TLS modes.

const open: MysqlSession[] = [];
async function connect(server: TestServer, overrides: Partial<ConnectParams> = {}): Promise<MysqlSession> {
  const session = await connectMysql(params(server, overrides), new AbortController().signal, server.flavor);
  open.push(session);
  return session;
}
afterAll(async () => {
  for (const session of open) await session.close().catch(() => undefined);
});

const suffix = randomBytes(3).toString('hex');
const plain = { mode: 'disable' as const, ca: null, cert: null, key: null, servername: null };
const scalar = async (session: MysqlSession, sql: string): Promise<unknown> =>
  (await session.query(sql))[0]?.[0];

describe.each(SERVERS)('connect: $label', (server) => {
  it('connects and reads the server version, flavour and sql_mode', async () => {
    const session = await connect(server);
    expect(session.isAlive()).toBe(true);
    expect(session.server.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(session.server.flavor).toBe(server.flavor);
    expect(session.server.versionNumber).toBeGreaterThan(80000);
    expect(session.server.sqlMode).toBe(await scalar(session, 'SELECT @@SESSION.sql_mode'));
  });

  it('reads sql_mode again after a statement changes it, a prepared one included (ROB-96)', async () => {
    const session = await connect(server);
    const run = (sql: string) =>
      session.execute(sql, {
        signal: new AbortController().signal,
        batchSize: 10,
        onColumns: () => undefined,
        onRows: () => Promise.resolve(),
      });
    const before = session.server;
    await run("SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_BACKSLASH_ESCAPES'");
    expect(session.server.sqlMode).toBe(await scalar(session, 'SELECT @@SESSION.sql_mode'));
    expect(session.server.sqlMode).toMatch(/\bNO_BACKSLASH_ESCAPES\b/);
    expect({ ...session.server, sqlMode: before.sqlMode }).toEqual(before);
    await run("PREPARE reset_mode FROM 'SET SESSION sql_mode = ''STRICT_ALL_TABLES'''");
    await run('EXECUTE reset_mode');
    expect(session.server.sqlMode).toBe('STRICT_ALL_TABLES');
  });

  it("uses the connection's thread id as backendId", async () => {
    const session = await connect(server);
    expect(session.backendId).toBe(String(await scalar(session, 'SELECT CONNECTION_ID()')));
  });

  it('opens the requested database', async () => {
    const session = await connect(server, { database: 'mysql' });
    expect(await session.currentDatabase()).toBe('mysql');
    expect(await session.currentSchema()).toBeNull();
  });

  it('maps a wrong password to AUTH_FAILED without echoing it', async () => {
    const error = await connect(server, { password: 'suite-wrong-password-xyz' }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'AUTH_FAILED', engineCode: '1045' });
    expect(JSON.stringify(error)).not.toContain('suite-wrong-password-xyz');
  });

  it('maps an unknown database to DATABASE_NOT_FOUND', async () => {
    await expect(connect(server, { database: `suite_missing_${suffix}` })).rejects.toMatchObject({
      code: 'DATABASE_NOT_FOUND',
      engineCode: '1049',
    });
  });

  it('maps a closed port to CONNECTION_REFUSED', async () => {
    await expect(connect({ ...server, port: 1 })).rejects.toMatchObject({ code: 'CONNECTION_REFUSED' });
  });

  it('honours an abort signal', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(connectMysql(params(server), controller.signal, server.flavor)).rejects.toMatchObject({
      code: 'CANCELLED',
    });
  });

  it('sets a read-only session with SET SESSION TRANSACTION READ ONLY', async () => {
    const session = await connect(server, { readOnly: true });
    const variable =
      server.flavor === 'mariadb' ? '@@SESSION.tx_read_only' : '@@SESSION.transaction_read_only';
    expect(Number(await scalar(session, `SELECT ${variable}`))).toBe(1);
  });

  it('closes', async () => {
    const session = await connect(server);
    await session.close();
    expect(session.isAlive()).toBe(false);
  });
});

describe.each(MYSQL_SERVERS)('caching_sha2_password: $label', (server) => {
  const user = `suite_sha2_${server.port}_${suffix}`;
  beforeAll(() =>
    asRoot(server, [`CREATE USER '${user}'@'%' IDENTIFIED WITH caching_sha2_password BY 'sha2-pw'`]),
  );
  afterAll(() => asRoot(server, [`DROP USER IF EXISTS '${user}'@'%'`]));

  it('refuses RSA key retrieval over plain TCP by default, with a hint about the risk', async () => {
    const error = await connect(server, { user, password: 'sha2-pw', ssl: plain }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'AUTH_FAILED' });
    expect((error as { hint?: string }).hint).toMatch(/allow public key retrieval/i);
    expect((error as { hint?: string }).hint).toMatch(/man-in-the-middle/i);
  });

  it('logs in over plain TCP once public key retrieval is allowed', async () => {
    const session = await connect(server, {
      user,
      password: 'sha2-pw',
      ssl: plain,
      options: { allowPublicKeyRetrieval: 'true' },
    });
    expect(String(await scalar(session, 'SELECT CURRENT_USER()'))).toContain(user);
  });

  it('logs in over TLS without key retrieval', async () => {
    await asRoot(server, ['FLUSH PRIVILEGES']); // empties the fast-auth cache: a full authentication follows
    const session = await connect(server, {
      user,
      password: 'sha2-pw',
      ssl: { ...plain, mode: 'require' },
    });
    expect(String(await scalar(session, 'SELECT CURRENT_USER()'))).toContain(user);
  });
});

const mysql80 = MYSQL_SERVERS.filter((s) => s.label === 'mysql80');

describe.each(mysql80)('sha256_password: $label', (server) => {
  const user = `suite_sha256_${suffix}`;
  beforeAll(() =>
    asRoot(server, [`CREATE USER '${user}'@'%' IDENTIFIED WITH sha256_password BY 'sha256-pw'`]),
  );
  afterAll(() => asRoot(server, [`DROP USER IF EXISTS '${user}'@'%'`]));

  it('refuses RSA key retrieval over plain TCP by default', async () => {
    const error = await connect(server, { user, password: 'sha256-pw', ssl: plain }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'AUTH_FAILED' });
    expect((error as { hint?: string }).hint).toMatch(/allow public key retrieval/i);
  });

  it('logs in over plain TCP with key retrieval allowed, and over TLS', async () => {
    await connect(server, {
      user,
      password: 'sha256-pw',
      ssl: plain,
      options: { allowPublicKeyRetrieval: 'true' },
    });
    await connect(server, { user, password: 'sha256-pw', ssl: { ...plain, mode: 'require' } });
  });
});

describe.each([...mysql80, ...MARIADB_SERVERS])('mysql_native_password: $label', (server) => {
  const user = `suite_native_${suffix}`;
  beforeAll(() =>
    asRoot(server, [
      server.flavor === 'mariadb'
        ? `CREATE USER '${user}'@'%' IDENTIFIED VIA mysql_native_password USING PASSWORD('native-pw')`
        : `CREATE USER '${user}'@'%' IDENTIFIED WITH mysql_native_password BY 'native-pw'`,
    ]),
  );
  afterAll(() => asRoot(server, [`DROP USER IF EXISTS '${user}'@'%'`]));

  it('logs in over plain TCP', async () => {
    const session = await connect(server, { user, password: 'native-pw', ssl: plain });
    expect(String(await scalar(session, 'SELECT CURRENT_USER()'))).toContain(user);
  });
});

describe.each(MARIADB_SERVERS)('client_ed25519: $label', (server) => {
  const user = `suite_ed25519_${suffix}`;
  beforeAll(async () => {
    await asRoot(server, ["INSTALL SONAME 'auth_ed25519'"]).catch(() => undefined); // already installed
    await asRoot(server, [`CREATE USER '${user}'@'%' IDENTIFIED VIA ed25519 USING PASSWORD('ed-pw 🦄')`]);
  });
  afterAll(() => asRoot(server, [`DROP USER IF EXISTS '${user}'@'%'`]));

  it('logs in with the ed25519 plugin', async () => {
    const session = await connect(server, { user, password: 'ed-pw 🦄', ssl: plain });
    expect(String(await scalar(session, 'SELECT CURRENT_USER()'))).toContain(user);
  });

  it('maps a wrong ed25519 password to AUTH_FAILED', async () => {
    await expect(connect(server, { user, password: 'nope', ssl: plain })).rejects.toMatchObject({
      code: 'AUTH_FAILED',
    });
  });
});

describe('TLS modes against mysql84', () => {
  const server = TLS_SERVER as TestServer;
  const ca = tlsFile('ca.crt');
  const otherCa = tlsFile('other-ca.crt');
  const tls = (mode: ConnectParams['ssl']['mode'], extra: Partial<ConnectParams['ssl']> = {}) => ({
    ssl: { ...plain, mode, ...extra },
  });
  const cipher = async (session: MysqlSession) => {
    const value = (await session.query("SHOW SESSION STATUS LIKE 'Ssl_cipher'"))[0]?.[1];
    return typeof value === 'string' ? value : '';
  };

  it('disable: plain TCP', async () => {
    expect(await cipher(await connect(server, tls('disable')))).toBe('');
  });

  it('prefer: TLS when the server offers it', async () => {
    expect(await cipher(await connect(server, tls('prefer')))).not.toBe('');
  });

  it('require: TLS without certificate checks', async () => {
    expect(await cipher(await connect(server, tls('require', { ca: otherCa })))).not.toBe('');
  });

  it('verify-ca: accepts the right CA and rejects another with TLS_ERROR', async () => {
    expect(
      await cipher(await connect(server, tls('verify-ca', { ca, servername: 'wrong.example' }))),
    ).not.toBe('');
    await expect(connect(server, tls('verify-ca', { ca: otherCa }))).rejects.toMatchObject({
      code: 'TLS_ERROR',
    });
  });

  it('verify-full through a socket factory: TLS over the socket it made (suite principles §3.2)', async () => {
    const made: net.Socket[] = [];
    const socketFactory = () => {
      const socket = new net.Socket();
      made.push(socket);
      return socket;
    };
    expect(await cipher(await connect(server, { ...tls('verify-full', { ca }), socketFactory }))).not.toBe(
      '',
    );
    expect(made).toHaveLength(1);
  });

  it('verify-full: checks the CA and the host name', async () => {
    expect(await cipher(await connect(server, tls('verify-full', { ca })))).not.toBe('');
    expect(await cipher(await connect(server, tls('verify-full', { ca, servername: 'mysql84' })))).not.toBe(
      '',
    );
    await expect(
      connect(server, tls('verify-full', { ca, servername: 'wrong.example' })),
    ).rejects.toMatchObject({
      code: 'TLS_ERROR',
    });
    await expect(connect(server, tls('verify-full', { ca: otherCa }))).rejects.toMatchObject({
      code: 'TLS_ERROR',
    });
  });
});

describe.each(MARIADB_SERVERS.filter((s) => s.label === 'mariadb1011'))(
  'TLS against a server without TLS: $label',
  (server) => {
    it('prefer falls back to plain TCP', async () => {
      const session = await connect(server, { ssl: { ...plain, mode: 'prefer' } });
      expect(session.isAlive()).toBe(true);
    });

    it('require fails with TLS_ERROR', async () => {
      await expect(connect(server, { ssl: { ...plain, mode: 'require' } })).rejects.toMatchObject({
        code: 'TLS_ERROR',
      });
    });
  },
);

describe.each(MYSQL_SERVERS)('connection attributes: $label', (server) => {
  it('sends applicationName as program_name', async () => {
    const session = await connect(server, { applicationName: 'suite-attr-probe' });
    const rows = await session.query(
      `SELECT ATTR_VALUE FROM performance_schema.session_connect_attrs WHERE PROCESSLIST_ID = ${session.backendId} AND ATTR_NAME = 'program_name'`,
    );
    expect(rows[0]?.[0]).toBe('suite-attr-probe');
  });
});
