import { createFakeDriver } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { collectDrivers, createDriverRegistry, loadBuiltinDrivers } from '../src/server/drivers';

describe('driver registry', () => {
  it('discovers the nine built-in engines from src/drivers', () => {
    const registry = createDriverRegistry(loadBuiltinDrivers());
    expect(registry.list().map((d) => d.engine)).toEqual([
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
