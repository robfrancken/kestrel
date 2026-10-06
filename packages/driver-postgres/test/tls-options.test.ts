import type { ConnectParams } from '@suite/driver-api';
import pg from 'pg';
import { describe, expect, it } from 'vitest';

import { pgClientConfig } from '../src/connect';

const params = (overrides: Partial<ConnectParams> = {}): ConnectParams => ({
  host: 'db.example.com',
  port: 5432,
  socketPath: null,
  user: 'ada',
  password: 'pw',
  database: 'shop',
  file: null,
  ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
  options: {},
  readOnly: false,
  applicationName: 'TestApp',
  connectTimeoutMs: 5000,
  statementTimeoutMs: null,
  ...overrides,
});
const ssl = (mode: ConnectParams['ssl']['mode'], extra: Partial<ConnectParams['ssl']> = {}) =>
  pgClientConfig(params({ ssl: { mode, ca: null, cert: null, key: null, servername: null, ...extra } })).ssl;

describe('pgClientConfig', () => {
  it('maps host, port, user, database, application name, timeouts and keepalive', () => {
    const config = pgClientConfig(params({ statementTimeoutMs: 1500 }));
    expect(config).toMatchObject({
      host: 'db.example.com',
      port: 5432,
      user: 'ada',
      database: 'shop',
      application_name: 'TestApp',
      connectionTimeoutMillis: 5000,
      statement_timeout: 1500,
      keepAlive: true,
    });
  });

  it('connects through a Unix socket when socketPath is set', () => {
    expect(pgClientConfig(params({ socketPath: '/var/run/postgresql', host: null }))).toMatchObject({
      host: '/var/run/postgresql',
    });
  });

  it('sets ISO date output and the advanced options as startup settings', () => {
    const config = pgClientConfig(
      params({ options: { search_path: 'app, public', timezone: 'Europe/Berlin' } }),
    );
    expect(config.options).toBe(
      '-c DateStyle=ISO,MDY -c IntervalStyle=postgres -c bytea_output=hex -c search_path=app,\\ public -c TimeZone=Europe/Berlin',
    );
  });

  it('opens read-only sessions with default_transaction_read_only', () => {
    expect(pgClientConfig(params({ readOnly: true })).options).toContain(
      '-c default_transaction_read_only=on',
    );
  });

  it('maps every TLS mode', () => {
    expect(ssl('disable')).toBe(false);
    expect(ssl('prefer')).toEqual({ rejectUnauthorized: false });
    expect(ssl('require')).toEqual({ rejectUnauthorized: false });
    const verifyCa = ssl('verify-ca', { ca: 'CA PEM' });
    expect(verifyCa).toMatchObject({ rejectUnauthorized: true, ca: 'CA PEM' });
    expect(typeof (verifyCa as { checkServerIdentity?: unknown }).checkServerIdentity).toBe('function');
    expect((verifyCa as { checkServerIdentity: () => unknown }).checkServerIdentity()).toBeUndefined();
    const verifyFull = ssl('verify-full', { ca: 'CA PEM', servername: 'db.internal' });
    expect(verifyFull).toEqual({ rejectUnauthorized: true, ca: 'CA PEM', servername: 'db.internal' });
    expect(ssl('require', { cert: 'CERT', key: 'KEY' })).toEqual({
      rejectUnauthorized: false,
      cert: 'CERT',
      key: 'KEY',
    });
  });

  it('turns TLS off for the plain retry of prefer', () => {
    expect(
      pgClientConfig(params({ ssl: { mode: 'prefer', ca: null, cert: null, key: null, servername: null } }), {
        plain: true,
      }).ssl,
    ).toBe(false);
  });

  it('parses every type as raw text per client and leaves the global parsers alone', () => {
    const globalParser = (oid: number) => pg.types.getTypeParser(oid) as (value: string) => unknown;
    const before = [1700, 20, 1184, 1082, 114].map(globalParser);
    const config = pgClientConfig(params());
    const types = config.types as { getTypeParser(oid: number, format?: string): (value: string) => unknown };
    for (const oid of [1700, 20, 1184, 1082, 114, 1007, 16])
      expect(types.getTypeParser(oid)('raw')).toBe('raw');
    expect([1700, 20, 1184, 1082, 114].map(globalParser)).toEqual(before);
    expect(globalParser(1700)('1.50')).toBe('1.50');
    expect(globalParser(20)('9007199254740993')).toBe('9007199254740993');
  });
});
