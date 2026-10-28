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
  ] as const)('%s', (engine, expected) => {
    expect(qualifiedName(engine, ref)).toBe(expected);
  });

  it('leaves out a missing schema or database', () => {
    expect(qualifiedName('postgres', { ...ref, schema: null })).toBe('"peo""ple"');
    expect(qualifiedName('mysql', { ...ref, database: null })).toBe('`peo"ple`');
    expect(qualifiedName('sqlserver', { ...ref, schema: null })).toBe('[peo"ple]');
  });
});
