import type { ConnectParams } from '@suite/driver-api';
import mysql, { type SslOptions } from 'mysql2';
import { afterEach, describe, expect, it } from 'vitest';

import { connectionOptions, connectMysql } from '../src/connect';
import { hasOpenssl, selfSigned, startFakeMysql, type FakeMysql } from './fixtures/fake-server';

// WP 5.19 §3.5 (approval change 5): a cloud sign-in's token is sent as `mysql_clear_password` only when the connect has
// TLS options. mysql2 refuses the plugin by default; the driver adds it for `cloudToken` over TLS and nowhere else, so
// `prefer`'s retry on plain TCP never sends the token.

const TOKEN = 'rds.example.com:3306/?Action=connect&X-Amz-Signature=cafe';
const params = (overrides: Partial<ConnectParams> = {}): ConnectParams => ({
  host: '127.0.0.1',
  port: 3306,
  socketPath: null,
  user: 'iam_user',
  password: TOKEN,
  database: null,
  file: null,
  ssl: { mode: 'require', ca: null, cert: null, key: null, servername: null },
  options: {},
  readOnly: false,
  applicationName: 'TestApp',
  connectTimeoutMs: 5000,
  statementTimeoutMs: null,
  ...overrides,
});
const TLS: SslOptions = { rejectUnauthorized: false, verifyIdentity: false };
const disable = { mode: 'disable', ca: null, cert: null, key: null, servername: null } as const;
const prefer = { ...disable, mode: 'prefer' } as const;

const servers: FakeMysql[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});
async function fake(withTls: boolean): Promise<FakeMysql> {
  const server = await startFakeMysql(withTls ? selfSigned() : null);
  servers.push(server);
  return server;
}

/** Connects mysql2 with the driver's options; answers whether it signed in. */
function signIn(options: mysql.ConnectionOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const connection = mysql.createConnection(options);
    connection.once('connect', () => {
      connection.destroy();
      resolve(true);
    });
    connection.once('error', () => {
      connection.destroy();
      resolve(false);
    });
  });
}

const cleartext = (options: mysql.ConnectionOptions) =>
  (options.authPlugins as Record<string, unknown> | undefined)?.['mysql_clear_password'];

describe('connectionOptions and mysql_clear_password', () => {
  it('sets the cleartext plugin only for a cloud token with TLS options', () => {
    expect(cleartext(connectionOptions(params({ cloudToken: 'awsRdsIam' }), TLS))).toBeTypeOf('function');
    expect(
      cleartext(connectionOptions(params({ cloudToken: 'awsRdsIam', ssl: disable }), undefined)),
    ).toBeUndefined();
    expect(cleartext(connectionOptions(params(), TLS))).toBeUndefined();
  });
});

describe.skipIf(!hasOpenssl())('against a fake server that switches to mysql_clear_password', () => {
  it('answers with the token and a NUL, over TLS, for a cloud token', async () => {
    const server = await fake(true);
    const options = connectionOptions(params({ port: server.port, cloudToken: 'awsRdsIam' }), TLS);
    expect(await signIn(options)).toBe(true);
    expect(server.replies).toEqual([{ data: Buffer.from(`${TOKEN}\0`), tls: true }]);
  });

  it("sends nothing with ssl disabled: mysql2's refusal stays", async () => {
    const server = await fake(false);
    const options = connectionOptions(
      params({ port: server.port, cloudToken: 'awsRdsIam', ssl: disable }),
      undefined,
    );
    expect(await signIn(options)).toBe(false);
    expect(server.replies).toEqual([]);
  });

  it("sends nothing on prefer's retry over plain TCP, when the server has no TLS", async () => {
    const server = await fake(false);
    const error = await connectMysql(
      params({ port: server.port, cloudToken: 'awsRdsIam', ssl: prefer }),
      new AbortController().signal,
      'mysql',
    ).catch((e: unknown) => e);
    // The retry reached sign-in (one auth switch) and mysql2 refused the plugin there (review of #514, 6).
    expect(server.switches()).toBe(1);
    expect((error as { message: string }).message).toMatch(/mysql_clear_password/);
    expect(server.replies).toEqual([]);
  });

  it('sends nothing for an ordinary password, even over TLS', async () => {
    const server = await fake(true);
    expect(await signIn(connectionOptions(params({ port: server.port, password: 'pw' }), TLS))).toBe(false);
    expect(server.replies).toEqual([]);
  });
});
