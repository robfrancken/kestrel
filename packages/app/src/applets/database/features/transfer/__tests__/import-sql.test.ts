import { describe, expect, it } from 'vitest';

import { qualifiedName } from '../composables/import-sql';

// The import's INSERT names its table as each engine's dialect does (driver-*/src/dialect/quote.ts `qualify`).

describe('qualifiedName', () => {
  const ref = { database: 'shop', schema: 'public', name: 'peo"ple' };
  it.each([
    ['postgres', '"public"."peo""ple"'],
    ['mysql', '`shop`.`peo"ple`'],
    ['mariadb', '`shop`.`peo"ple`'],
    ['sqlite', '"peo""ple"'],
    ['sqlserver', '[public].[peo"ple]'],
    ['clickhouse', '`shop`.`peo"ple`'],
  ] as const)('%s', (engine, expected) => {
    expect(qualifiedName(engine, ref)).toBe(expected);
  });

  it('leaves out a missing schema or database', () => {
    expect(qualifiedName('postgres', { ...ref, schema: null })).toBe('"peo""ple"');
    expect(qualifiedName('mysql', { ...ref, database: null })).toBe('`peo"ple`');
    expect(qualifiedName('sqlserver', { ...ref, schema: null })).toBe('[peo"ple]');
    expect(qualifiedName('clickhouse', { ...ref, database: null })).toBe('`peo"ple`');
  });

  // WP 5.5: ClickHouse's names are in backticks, a backtick doubled and a backslash escaped.
  it('writes ClickHouse tables with their database', () => {
    expect(qualifiedName('clickhouse', { database: 'db', schema: null, name: 't' })).toBe('`db`.`t`');
    expect(qualifiedName('clickhouse', { database: 'db', schema: null, name: 'a`b\\c' })).toBe(
      '`db`.`a``b\\\\c`',
    );
  });
});
