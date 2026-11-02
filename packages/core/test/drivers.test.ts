import { createFakeDriver } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import {
  claimClash,
  collectDrivers,
  createClaims,
  createDriverRegistry,
  loadBuiltinDrivers,
} from '../src/server/drivers';

describe('driver registry', () => {
  it('discovers the nine built-in engines from src/drivers', () => {
    const registry = createDriverRegistry(loadBuiltinDrivers());
    expect(registry.list().map((d) => d.engine)).toEqual([
      'clickhouse',
      'cockroachdb',
      'duckdb',
      'libsql',
      'mysql',
      'mariadb',
      'postgres',
      'redshift',
      'sqlite',
      'sqlserver',
    ]);
    expect(registry.get('mariadb').info.displayName).toBe('MariaDB');
  });

  // WP 5.6 (PGC-1): the Postgres driver's two other profiles, each under its own engine id and dialect.
  it('registers CockroachDB and Amazon Redshift with dialects of their own', () => {
    const registry = createDriverRegistry(loadBuiltinDrivers());
    expect(registry.get('cockroachdb').info.displayName).toBe('CockroachDB');
    expect(registry.get('redshift').info.displayName).toBe('Amazon Redshift');
    expect(registry.get('cockroachdb').createDialect(null).sqlToolsDialect).toBe('cockroachdb');
    expect(registry.get('redshift').createDialect(null).sqlToolsDialect).toBe('redshift');
    expect(registry.get('redshift').info.capabilities.savepoints).toBe(false);
  });

  it('rejects two drivers for one engine', () => {
    const fake = createFakeDriver().descriptor;
    expect(() => createDriverRegistry([fake, fake])).toThrow(/Two drivers register engine "fake"/);
  });

  // Review of #482, item 5 (WP 5.1 PR 6), the routing side: a URL's scheme or a file's extension picks one driver, so no
  // two drivers may claim one, and none may claim http, https or file. Discovery already drops an external driver
  // that would; the registry refuses it too, so routing never depends on order.
  it('rejects two drivers claiming one URL scheme or file extension', () => {
    const one = createFakeDriver({ engine: 'one' }).descriptor;
    const two = createFakeDriver({ engine: 'two' }).descriptor;
    expect(() => createDriverRegistry([one, two])).toThrow(/Two drivers claim the URL scheme "fake"/);
    const files = (engine: string, fileExtensions: string[]) => {
      const descriptor = createFakeDriver({ engine }).descriptor;
      return { ...descriptor, info: { ...descriptor.info, urlSchemes: [engine], fileExtensions } };
    };
    expect(() => createDriverRegistry([files('one', ['db']), files('two', ['DB'])])).toThrow(
      /Two drivers claim the file extension "db"/,
    );
  });

  it('rejects a driver claiming http, https or file', () => {
    for (const scheme of ['http', 'https', 'file', 'HTTPS']) {
      const descriptor = createFakeDriver().descriptor;
      expect(() =>
        createDriverRegistry([{ ...descriptor, info: { ...descriptor.info, urlSchemes: [scheme] } }]),
      ).toThrow(/can’t claim the URL scheme/);
    }
  });

  // Review of #493, H1: the registry's rule, shared with loadExternalDrivers, which drops an external driver that would
  // break it instead of letting the core fail to start.
  it('names what a driver would claim twice, against the claims so far', () => {
    const claims = createClaims([createFakeDriver({ engine: 'one' }).descriptor.info]);
    const info = (engine: string, urlSchemes: string[], fileExtensions: string[] = []) => ({
      ...createFakeDriver({ engine }).descriptor.info,
      urlSchemes,
      fileExtensions,
    });
    expect(claimClash(claims, info('one', ['other']))).toMatch(/engine "one"/);
    expect(claimClash(claims, info('two', ['fake']))).toMatch(/URL scheme "fake"/);
    expect(claimClash(claims, info('two', ['https']))).toMatch(/can’t claim the URL scheme "https"/);
    expect(claimClash(claims, info('two', ['two'], ['db']))).toBeNull();
  });

  it('accepts the built-in drivers’ schemes and extensions together', () => {
    expect(() => createDriverRegistry(loadBuiltinDrivers())).not.toThrow();
  });

  it('reports an unknown engine as UNSUPPORTED', () => {
    expect(() => createDriverRegistry([]).get('oracle')).toThrow(
      expect.objectContaining({ code: 'UNSUPPORTED' }),
    );
  });

  it('hands out copies of driver info', () => {
    const registry = createDriverRegistry([createFakeDriver().descriptor]);
    const [info] = registry.list();
    if (info) info.displayName = 'changed';
    expect(registry.list()[0]?.displayName).toBe('Fake');
  });

  it('accepts files exporting one descriptor or several', () => {
    const a = createFakeDriver({ engine: 'a' }).descriptor;
    const b = createFakeDriver({ engine: 'b' }).descriptor;
    expect(collectDrivers({ './one.ts': { default: a }, './two.ts': { default: [b] } })).toEqual([a, b]);
    expect(() => collectDrivers({ './none.ts': {} })).toThrow(/has no default export/);
  });
});
