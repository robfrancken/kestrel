import { createFakeDriver } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { collectDrivers, createDriverRegistry, loadBuiltinDrivers } from '../src/server/drivers';

describe('driver registry', () => {
  it('discovers the seven built-in engines from src/drivers', () => {
    const registry = createDriverRegistry(loadBuiltinDrivers());
    expect(registry.list().map((d) => d.engine)).toEqual([
      'duckdb',
      'libsql',
      'mysql',
      'mariadb',
      'postgres',
      'sqlite',
      'sqlserver',
    ]);
    expect(registry.get('mariadb').info.displayName).toBe('MariaDB');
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
