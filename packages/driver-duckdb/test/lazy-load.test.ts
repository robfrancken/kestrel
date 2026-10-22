import { expect, it, vi } from 'vitest';

// WP 5.4 plan §2.3 (PERF-1, PERF-2): the desktop build hands the core a stand-in for @duckdb/node-api that loads the
// 117 MB library the first time code touches it (apps/desktop LAZY_DEPENDENCIES). The core loads every driver at
// start, so importing this one must touch nothing of the library: here every export throws when it's used.

const touched: string[] = [];

vi.mock('@duckdb/node-api', () => {
  const trap = (name: string): unknown =>
    new Proxy(function stand() {}, {
      get(_target, key) {
        touched.push(`${name}.${String(key)}`);
        throw new Error(`${name} was used while the driver loaded`);
      },
      apply() {
        touched.push(`${name}()`);
        throw new Error(`${name} was called while the driver loaded`);
      },
      construct() {
        touched.push(`new ${name}`);
        throw new Error(`${name} was constructed while the driver loaded`);
      },
    });
  const names = [
    'BIGINT',
    'BLOB',
    'BOOLEAN',
    'DOUBLE',
    'DuckDBDateValue',
    'DuckDBDecimalValue',
    'DuckDBInstance',
    'DuckDBTypeId',
    'HUGEINT',
    'ResultReturnType',
    'StatementType',
    'VARCHAR',
    'blobValue',
    'timestampValue',
    'version',
  ];
  return Object.fromEntries(names.map((name) => [name, trap(name)]));
});

// Importing the driver compiles it and its packages for the first time in this file: slow on a busy machine.
it(
  'loads, describes itself and writes SQL without touching @duckdb/node-api',
  { timeout: 30_000 },
  async () => {
    const driver = await import('../src');
    expect(driver.duckdbDescriptor.info.engine).toBe('duckdb');
    expect(driver.duckdbDescriptor.parseUrl('/data/orders.parquet').draft).toMatchObject({
      engine: 'duckdb',
    });
    expect(driver.createDuckdbDialect().literal({ $t: 'date', v: '2026-01-01' })).toBe("DATE '2026-01-01'");
    expect(touched).toEqual([]);
  },
);
