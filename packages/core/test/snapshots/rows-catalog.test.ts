import { mariadbDescriptor, mysqlDescriptor } from '@suite/driver-mysql';
import { postgresDescriptor } from '@suite/driver-postgres';
import { sqliteDescriptor } from '@suite/driver-sqlite';
import { describe, expect, it } from 'vitest';

import { summarize } from '#core/runtime/safety';
import {
  catalogSql,
  columnsSql,
  countSql,
  selectSql,
  tablesOf,
  type RowsEngine,
} from '#core/snapshots/rows/catalog';

// Capture and snapshot design §10.3 and §12 (WP 13.19b): every statement a rows snapshot runs is one read the safety
// gate lets the app run, on each engine (split and classified as the export's query source does); names are quoted, the database a literal; text keys are read in byte order.

const DIALECTS: [RowsEngine, ReturnType<typeof postgresDescriptor.createDialect>][] = [
  ['postgres', postgresDescriptor.createDialect(null)],
  ['mysql', mysqlDescriptor.createDialect({ version: '8.4.0', versionNumber: 80400, flavor: null })],
  [
    'mariadb',
    mariadbDescriptor.createDialect({ version: '11.8.2-MariaDB', versionNumber: 110802, flavor: 'mariadb' }),
  ],
  ['sqlite', sqliteDescriptor.createDialect(null)],
];

const table = {
  schema: 'billing',
  name: 'odd"name`',
  key: [
    { column: 'id', numeric: true, type: 'integer' },
    { column: 'code', numeric: false, type: 'text' },
  ],
};

describe.each(DIALECTS)('a rows snapshot on %s', (engine, dialect) => {
  it('runs only single reads the gate lets the app run', () => {
    for (const sql of [
      catalogSql(engine, dialect, "shop'; DROP TABLE x; --"),
      selectSql(engine, dialect, 'shop', table),
      countSql(engine, dialect, 'shop', table),
      columnsSql(engine, dialect, 'shop', table),
    ]) {
      const statements = summarize(sql, dialect.sqlToolsDialect);
      expect(statements, sql).toHaveLength(1);
      expect(statements[0]?.classification.kind, sql).toBe('read');
    }
  });

  it('reads a text key in byte order and a number by value', () => {
    const sql = selectSql(engine, dialect, 'shop', table);
    const order = sql.slice(sql.indexOf('ORDER BY'));
    expect(order).toMatch(
      {
        postgres: /^ORDER BY "id", "code"::text COLLATE "C"$/,
        mysql: /^ORDER BY `id`, CAST\(`code` AS BINARY\)$/,
        mariadb: /^ORDER BY `id`, CAST\(`code` AS BINARY\)$/,
        sqlite: /^ORDER BY "id" COLLATE BINARY, "code" COLLATE BINARY$/,
      }[engine],
    );
  });
});

describe('the catalog read', () => {
  it('groups key columns by table, in key order, and gives a table without them no key', () => {
    expect(
      tablesOf('postgres', [
        ['public', 'orders', 'id', true, 'integer'],
        ['public', 'order_items', 'order_id', true, 'bigint'],
        ['public', 'order_items', 'sku', false, 'character varying(20)'],
        ['public', 'log', null, null, null],
      ]),
    ).toEqual([
      { schema: 'public', name: 'orders', key: [{ column: 'id', numeric: true, type: 'integer' }] },
      {
        schema: 'public',
        name: 'order_items',
        key: [
          { column: 'order_id', numeric: true, type: 'bigint' },
          { column: 'sku', numeric: false, type: 'character varying(20)' },
        ],
      },
      { schema: 'public', name: 'log', key: null },
    ]);
    expect(
      tablesOf('mysql', [
        [null, 'orders', 'id', 'bigint', 'bigint unsigned'],
        [null, 'tags', 'name', 'varchar', 'varchar(20)'],
      ]),
    ).toEqual([
      { schema: null, name: 'orders', key: [{ column: 'id', numeric: true, type: 'bigint unsigned' }] },
      { schema: null, name: 'tags', key: [{ column: 'name', numeric: false, type: 'varchar(20)' }] },
    ]);
  });
});
