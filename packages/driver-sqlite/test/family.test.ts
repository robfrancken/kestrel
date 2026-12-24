import { describe, expect, expectTypeOf, it } from 'vitest';

import * as family from '../src/family';
import { bindValues } from '../src/bind';
import { columnMetas, kindOfDeclared } from '../src/columns';
import { createSqliteDialect } from '../src/dialect';
import { LOCKED_HINT, positionOf } from '../src/errors';
import { commandOf } from '../src/execute';
import { explainSqlite } from '../src/explain';
import { databaseInfo } from '../src/introspect/info';
import { SqliteIntrospector } from '../src/introspector';
import { cellValue } from '../src/values';

// @suite/driver-sqlite/family (WP 5.7): what a driver for a SQLite-compatible engine reuses. It re-exports the
// driver's own modules, so both drivers run the same code.
describe('@suite/driver-sqlite/family', () => {
  it('exports exactly the engine-agnostic modules, as the driver itself uses them', () => {
    expect(Object.keys(family).sort()).toEqual([
      'LOCKED_HINT',
      'SqliteIntrospector',
      'bindValues',
      'cellValue',
      'columnMetas',
      'commandOf',
      'createSqliteDialect',
      'explainSqlite',
      'kindOfDeclared',
      'positionOf',
    ]);
    expect(family.createSqliteDialect).toBe(createSqliteDialect);
    expect(family.SqliteIntrospector).toBe(SqliteIntrospector);
    expect(family.explainSqlite).toBe(explainSqlite);
    expect(family.commandOf).toBe(commandOf);
    expect(family.columnMetas).toBe(columnMetas);
    expect(family.kindOfDeclared).toBe(kindOfDeclared);
    expect(family.cellValue).toBe(cellValue);
    expect(family.bindValues).toBe(bindValues);
    expect(family.positionOf).toBe(positionOf);
    expect(family.LOCKED_HINT).toBe(LOCKED_HINT);
  });

  it('introspects a database that has no file (a libSQL server)', async () => {
    expectTypeOf<ConstructorParameters<typeof SqliteIntrospector>[1]>().toEqualTypeOf<string | null>();
    const run = (sql: string) =>
      Promise.resolve(
        sql.startsWith('PRAGMA journal_mode')
          ? [{ journal_mode: 'wal' }]
          : [{ page_count: 3, page_size: 4096 }],
      );
    const info = await databaseInfo(run, null, '3.45.1');
    expect(info).toEqual({
      'Page count': '3',
      'Page size': '4096',
      'Journal mode': 'wal',
      'SQLite version': '3.45.1',
    });
  });
});
