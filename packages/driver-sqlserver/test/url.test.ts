import { describe, expect, it } from 'vitest';

import { parseSqlserverUrl } from '../src/url';

const SSL = { caFile: null, certFile: null, keyFile: null };

describe('parseSqlserverUrl', () => {
  it('reads the URL form, with the password only in secrets', () => {
    const parsed = parseSqlserverUrl('mssql://app:p%40ss%3Bw%2Frd@db.example.com:14330/shop');
    expect(parsed).toEqual({
      draft: {
        engine: 'sqlserver',
        host: 'db.example.com',
        port: 14330,
        user: 'app',
        database: 'shop',
        ssl: { mode: 'verify-full', ...SSL },
        secrets: { dbPassword: 'p@ss;w/rd' },
      },
      warnings: [],
    });
    expect(JSON.stringify(parsed.draft).match(/p@ss/g)).toHaveLength(1);
  });

  it('reads the JDBC and Prisma form, with keys in any case', () => {
    expect(
      parseSqlserverUrl(
        'sqlserver://db.example.com:1434;DatabaseName=shop;User Id=app;Password={a;b}}c};encrypt=true',
      ),
    ).toEqual({
      draft: {
        engine: 'sqlserver',
        host: 'db.example.com',
        port: 1434,
        user: 'app',
        database: 'shop',
        ssl: { mode: 'verify-full', ...SSL },
        secrets: { dbPassword: 'a;b}c' },
      },
      warnings: [],
    });
    expect(parseSqlserverUrl('sqlserver://localhost;initial catalog=x;username=u').draft).toMatchObject({
      host: 'localhost',
      port: 1433,
      database: 'x',
      user: 'u',
    });
  });

  it('reads an IPv6 host and defaults the port to 1433', () => {
    expect(parseSqlserverUrl('mssql://u@[::1]/x').draft).toMatchObject({ host: '::1', port: 1433 });
  });

  it('maps encrypt and trustServerCertificate to TLS modes', () => {
    const mode = (url: string) => parseSqlserverUrl(url).draft.ssl?.mode;
    expect(mode('mssql://h/d?encrypt=false')).toBe('disable');
    expect(mode('sqlserver://h;encrypt=no')).toBe('disable');
    expect(mode('mssql://h/d?trustServerCertificate=true')).toBe('require');
    expect(mode('sqlserver://h;encrypt=true;TrustServerCertificate=true')).toBe('require');
    expect(mode('mssql://h/d?encrypt=true')).toBe('verify-full');
    expect(mode('mssql://h/d')).toBe('verify-full');
    const strict = parseSqlserverUrl('sqlserver://h;encrypt=strict');
    expect(strict.draft).toMatchObject({
      ssl: { mode: 'verify-full' },
      options: { strictEncryption: 'true' },
    });
  });

  it('keeps strict encryption checking the certificate', () => {
    const parsed = parseSqlserverUrl('sqlserver://h;encrypt=strict;trustServerCertificate=true');
    expect(parsed.draft.ssl?.mode).toBe('verify-full');
    expect(parsed.warnings).toEqual([
      'trustServerCertificate is ignored: strict encryption always checks the certificate.',
    ]);
  });

  it('keeps the host of a named instance, and says to use its port', () => {
    for (const url of [
      'mssql://u@db\\SQLEXPRESS/x',
      'mssql://u@db%5CSQLEXPRESS/x',
      'sqlserver://db\\SQLEXPRESS',
    ]) {
      const parsed = parseSqlserverUrl(url);
      expect(parsed.draft.host).toBe('db');
      expect(parsed.warnings).toEqual([
        "Named instances are reached by their port: enter the instance's port.",
      ]);
    }
  });

  it('warns about an unknown key by name, never by value', () => {
    const parsed = parseSqlserverUrl('sqlserver://h;applicationIntent=s3cr3t-value;encrypt=sometimes');
    expect(parsed.warnings).toEqual([
      'The URL parameter applicationIntent is not supported and is ignored.',
      'The URL parameter encrypt has a value that is not supported and is ignored.',
    ]);
    expect(parsed.warnings.join(' ')).not.toMatch(/s3cr3t|sometimes/);
  });

  it('refuses other schemes and malformed URLs', () => {
    expect(() => parseSqlserverUrl('postgres://h/d')).toThrow(/Not a valid SQL Server URL/);
    expect(() => parseSqlserverUrl('mssql://h:99999/d')).toThrow(/port/);
    expect(() => parseSqlserverUrl('mssql://u:%E0%A4%A@h/d')).toThrow(/percent-encoding/);
    expect(() => parseSqlserverUrl('sqlserver://h;password={unterminated')).toThrow(/brace/);
  });
});

describe('parseSqlserverUrl warnings near a password (review of #436)', () => {
  it('never echoes a bare word, or a key after the password', () => {
    for (const url of [
      'sqlserver://h;password=ab;cd;user=x',
      'sqlserver://h;password=ab;cd=ef',
      'sqlserver://h;stray;database=x',
    ]) {
      const { warnings } = parseSqlserverUrl(url);
      expect(warnings.length, url).toBeGreaterThan(0);
      expect(warnings.join(' '), url).not.toMatch(/\bcd\b|\bef\b|stray/);
    }
    expect(parseSqlserverUrl('sqlserver://h;password=ab;cd').warnings).toEqual([
      "Text after a ';' in the URL has no key=value and is ignored. A value that holds ';' goes in braces: password={…}.",
    ]);
    expect(parseSqlserverUrl('sqlserver://h;password=ab;cd=ef').warnings).toEqual([
      "A parameter after the password is not supported and is ignored. A password that holds ';' goes in braces: password={…}.",
    ]);
  });
});
