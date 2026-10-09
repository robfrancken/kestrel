import { describe, expect, it } from 'vitest';

import { mariadbDescriptor, mysqlDescriptor } from '../src';
import { parseMysqlUrl } from '../src/url';

describe('parseMysqlUrl', () => {
  it('reads user, percent-encoded password, host, port and database', () => {
    expect(parseMysqlUrl('mysql://app:p%40ss%3Aw%2Frd@db.example.com:3307/shop', 'mysql')).toEqual({
      draft: {
        engine: 'mysql',
        host: 'db.example.com',
        port: 3307,
        user: 'app',
        database: 'shop',
        secrets: { dbPassword: 'p@ss:w/rd' },
      },
      warnings: [],
    });
  });

  it('defaults the port to 3306', () => {
    expect(parseMysqlUrl('mariadb://root@localhost', 'mariadb').draft).toEqual({
      engine: 'mariadb',
      host: 'localhost',
      port: 3306,
      user: 'root',
    });
  });

  it('reads an IPv6 host', () => {
    expect(parseMysqlUrl('mysql://u@[::1]:3310/x', 'mysql').draft).toMatchObject({ host: '::1', port: 3310 });
  });

  it('reads a socket path from the socket parameter', () => {
    expect(parseMysqlUrl('mysql://u@localhost/db?socket=%2Ftmp%2Fmysql.sock', 'mysql').draft).toEqual({
      engine: 'mysql',
      socketPath: '/tmp/mysql.sock',
      host: null,
      user: 'u',
      database: 'db',
    });
  });

  it('reads a percent-encoded socket path in the host position', () => {
    expect(parseMysqlUrl('mysql://u@%2Fvar%2Frun%2Fmysqld.sock/db', 'mysql').draft).toMatchObject({
      socketPath: '/var/run/mysqld.sock',
      host: null,
    });
  });

  it('reads charset and allowPublicKeyRetrieval into options', () => {
    const { draft } = parseMysqlUrl('mysql://u@h/d?charset=latin1&allowPublicKeyRetrieval=true', 'mysql');
    expect(draft.options).toEqual({ charset: 'latin1', allowPublicKeyRetrieval: 'true' });
  });

  it.each([
    ['ssl-mode=DISABLED', 'disable'],
    ['ssl-mode=PREFERRED', 'prefer'],
    ['ssl-mode=REQUIRED', 'require'],
    ['ssl-mode=VERIFY_CA', 'verify-ca'],
    ['ssl-mode=VERIFY_IDENTITY', 'verify-full'],
    ['sslmode=verify-full', 'verify-full'],
  ])('reads %s as TLS mode %s', (query, mode) => {
    expect(parseMysqlUrl(`mysql://u@h/d?${query}`, 'mysql').draft.ssl).toEqual({
      mode,
      caFile: null,
      certFile: null,
      keyFile: null,
    });
  });

  it('warns about unknown parameters and TLS modes', () => {
    const { warnings } = parseMysqlUrl('mysql://u@h/d?ssl-mode=WEIRD&foo=1', 'mysql');
    expect(warnings).toHaveLength(2);
    expect(warnings.join(' ')).toMatch(/WEIRD/);
    expect(warnings.join(' ')).toMatch(/foo/);
  });

  it('rejects another scheme and a malformed URL with INVALID_INPUT', () => {
    expect(() => parseMysqlUrl('postgres://u@h/d', 'mysql')).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => parseMysqlUrl('mariadb://u@h/d', 'mysql')).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => parseMysqlUrl('not a url', 'mysql')).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => parseMysqlUrl('mysql://u@h:99999/d', 'mysql')).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });

  it('never puts the password in an error message', () => {
    try {
      parseMysqlUrl('mysql://u:s3cret%ZZ@h/d', 'mysql');
      expect.unreachable();
    } catch (error) {
      expect(String((error as Error).message)).not.toContain('s3cret');
    }
  });
});

describe('descriptor.parseUrl', () => {
  it('parses its own scheme', () => {
    expect(mysqlDescriptor.parseUrl('mysql://u@h/d').draft.engine).toBe('mysql');
    expect(mariadbDescriptor.parseUrl('mariadb://u@h/d').draft.engine).toBe('mariadb');
  });
});
