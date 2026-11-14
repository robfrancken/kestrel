import type { ObjectRef } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { CatalogSession, TextRow } from '../src/introspect/catalog';
import { readTable, readTables } from '../src/introspect/table';

// `tables()` (WP 5.12, DIFF-4): every table and view of a database from one query per part, each the same
// TableStructure `table(ref)` builds. A fake information_schema answers each part query for the whole database, or
// for the one table the query names, from the same rows.

/** Rows of each information_schema view, in the order the introspector selects their cells; first, the table. */
interface FakeSchema {
  TABLES: TextRow[];
  COLUMNS: TextRow[];
  VIEWS: TextRow[];
  STATISTICS: TextRow[];
  /** Outgoing keys: the table, constraint, column, referenced schema, table and column. */
  KEY_COLUMN_USAGE: TextRow[];
  REFERENTIAL_CONSTRAINTS: TextRow[];
  CHECK_CONSTRAINTS: TextRow[];
  TRIGGERS: TextRow[];
  INNODB_SYS_FOREIGN: TextRow[];
  INNODB_SYS_FOREIGN_COLS: TextRow[];
}

const tableRow = (name: string, type = 'BASE TABLE'): TextRow => [
  name,
  type,
  type === 'VIEW' ? null : 'InnoDB',
  type === 'VIEW' ? null : 'Dynamic',
  type === 'VIEW' ? null : 'utf8mb4_0900_ai_ci',
  null,
  type === 'VIEW' ? null : '16384',
  type === 'VIEW' ? null : '0',
  '2026-11-12 10:00:00',
  '',
];

const columnRow = (table: string, name: string, ordinal: number, extra = ''): TextRow => [
  table,
  name,
  String(ordinal),
  null,
  'NO',
  'int',
  null,
  '10',
  '0',
  null,
  null,
  'int',
  extra,
  '',
  '',
];

/** customers, orders (a key to customers), a view and a MariaDB sequence, plus `extra` tables keyed to customers. */
function schema(extra = 0): FakeSchema {
  const extras = Array.from({ length: extra }, (_, i) => `extra_${i}`);
  const keyed = ['orders', ...extras];
  return {
    TABLES: [
      tableRow('customers'),
      tableRow('orders'),
      tableRow('recent', 'VIEW'),
      tableRow('ticket', 'SEQUENCE'),
      ...extras.map((name) => tableRow(name)),
    ],
    COLUMNS: [
      ...['customers', 'orders', ...extras].map((t) => columnRow(t, 'id', 1, 'auto_increment')),
      ...keyed.map((t) => columnRow(t, 'customer_id', 2)),
      columnRow('customers', 'email', 2, 'on update CURRENT_TIMESTAMP'),
      columnRow('recent', 'id', 1),
    ],
    VIEWS: [['recent', 'select 1 AS `id`', 'NONE', 'NO', 'DEFINER', 'root@%']],
    STATISTICS: [
      ...['customers', 'orders', ...extras].map((t) => [t, 'PRIMARY', '0', 'id', null, 'A', 'BTREE', null]),
      ['customers', 'email', '0', 'email', null, 'A', 'BTREE', null],
      ...keyed.map((t) => [t, `${t}_customer_idx`, '1', 'customer_id', null, 'A', 'BTREE', null]),
    ],
    KEY_COLUMN_USAGE: keyed.map((t) => [t, `${t}_fk`, 'customer_id', 'shop', 'customers', 'id']),
    REFERENTIAL_CONSTRAINTS: keyed.map((t) => [t, `${t}_fk`, 'CASCADE', 'RESTRICT']),
    CHECK_CONSTRAINTS: [['orders', 'orders_chk', '(`customer_id` > 0)']],
    TRIGGERS: [['orders', 'orders_audit', 'AFTER', 'INSERT', 'SET @n = 1']],
    INNODB_SYS_FOREIGN: keyed.map((t) => ['shop/customers', `shop/${t}_fk`, `shop/${t}`]),
    INNODB_SYS_FOREIGN_COLS: keyed.map((t) => [`shop/${t}_fk`, 'customer_id']),
  };
}

const decode = (hex: string): string => Buffer.from(hex, 'hex').toString('utf8');

/** The table a part query is filtered on, if any. */
const tableFilter = (sql: string): string | null => {
  const match = /(?:REFERENCED_TABLE_NAME|EVENT_OBJECT_TABLE|TABLE_NAME) = _utf8mb4 X'([0-9a-f]*)'/.exec(sql);
  return match?.[1] === undefined ? null : decode(match[1]);
};

function answer(data: FakeSchema, sql: string): TextRow[] {
  const table = tableFilter(sql);
  const only = (rows: TextRow[]) => (table === null ? rows : rows.filter((row) => row[0] === table));
  if (sql.includes('INNODB_SYS_FOREIGN_COLS')) {
    const ids = [...sql.matchAll(/X'([0-9a-f]*)'/g)].map((m) => decode(m[1] ?? ''));
    return data.INNODB_SYS_FOREIGN_COLS.filter(([id]) => ids.includes(id ?? ''));
  }
  if (sql.includes('INNODB_SYS_FOREIGN')) {
    const exact = /REF_NAME = _utf8mb4 X'([0-9a-f]*)'/.exec(sql)?.[1];
    return data.INNODB_SYS_FOREIGN.filter(([ref]) => exact === undefined || ref === decode(exact));
  }
  if (sql.startsWith('SELECT 1 FROM information_schema.REFERENTIAL_CONSTRAINTS'))
    return data.KEY_COLUMN_USAGE.some(([, , , , ref]) => table === null || ref === table) ? [['1']] : [];
  if (sql.includes('FROM information_schema.KEY_COLUMN_USAGE WHERE REFERENCED_TABLE_SCHEMA'))
    return only(
      data.KEY_COLUMN_USAGE.map(([t, name, column, , ref]) => [
        ref ?? null,
        'shop',
        t ?? null,
        name ?? null,
        column ?? null,
      ]),
    );
  const view = /information_schema\.(\w+)/.exec(sql)?.[1];
  if (view === 'TABLE_CONSTRAINTS') return only(data.CHECK_CONSTRAINTS);
  if (view && view in data) return only(data[view as keyof FakeSchema]);
  throw new Error(`unexpected query: ${sql}`);
}

function fakeSession(data: FakeSchema, flavor: 'mysql' | 'mariadb' = 'mysql') {
  const sent: string[] = [];
  const connection = {
    query({ sql }: { sql: string }, callback: (error: Error | null, rows: unknown) => void) {
      sent.push(sql);
      callback(
        null,
        answer(data, sql).map((row) => row.map((cell) => (cell === null ? null : Buffer.from(cell)))),
      );
    },
  };
  const session = {
    connection,
    server: { version: '8.4.0', versionNumber: 80400, flavor, sqlMode: '' },
  } as unknown as CatalogSession;
  return { sent, session };
}

const ref = (name: string): ObjectRef => ({
  connectionId: '',
  database: 'shop',
  schema: null,
  name,
  kind: 'table',
});

const label = (r: ObjectRef) => `${r.kind}:${r.name}`;

describe.each(['mysql', 'mariadb'] as const)('readTables on %s', (flavor) => {
  it('returns the tables and views objects() lists, each as table(ref) does', async () => {
    const { session } = fakeSession(schema(), flavor);
    const structures = await readTables(session, 'shop', null);
    expect(structures.map((s) => label(s.ref))).toEqual(['table:customers', 'table:orders', 'view:recent']);
    for (const structure of structures)
      expect(structure, label(structure.ref)).toEqual(
        await readTable(session, 'shop', ref(structure.ref.name)),
      );
    const [customers, orders, recent] = structures;
    expect(customers?.referencedBy).toEqual([
      { schema: null, table: 'orders', name: 'orders_fk', columns: ['customer_id'] },
    ]);
    expect(customers?.info['onUpdate.email']).toMatch(/^CURRENT_TIMESTAMP/i);
    expect(orders?.foreignKeys).toEqual([
      {
        name: 'orders_fk',
        columns: ['customer_id'],
        referencedSchema: null,
        referencedTable: 'customers',
        referencedColumns: ['id'],
        onUpdate: 'cascade',
        onDelete: 'restrict',
      },
    ]);
    expect(orders?.checks.map((c) => c.name)).toEqual(['orders_chk']);
    expect(orders?.triggers.map((t) => t.name)).toEqual(['orders_audit']);
    expect(recent?.info['definer']).toBe('root@%');
  });

  it('sends as many statements for 500 more tables (DIFF-4)', async () => {
    const count = async (extra: number) => {
      const { sent, session } = fakeSession(schema(extra), flavor);
      expect(await readTables(session, 'shop', null)).toHaveLength(3 + extra);
      return sent.length;
    };
    const statements = await count(0);
    expect(statements).toBeLessThanOrEqual(10);
    expect(await count(500)).toBe(statements);
  });

  it('reads only what views have when the database has no tables', async () => {
    const data = schema();
    data.TABLES = data.TABLES.filter(([, type]) => type === 'VIEW');
    const { sent, session } = fakeSession(data, flavor);
    expect((await readTables(session, 'shop', null)).map((s) => label(s.ref))).toEqual(['view:recent']);
    expect(sent.map((sql) => /information_schema\.(\w+)/.exec(sql)?.[1])).toEqual([
      'TABLES',
      'COLUMNS',
      'VIEWS',
    ]);
  });

  it('still reads a table objects() leaves out when table(ref) names it', async () => {
    const { session } = fakeSession(schema(), flavor);
    expect((await readTable(session, 'shop', ref('ticket'))).ref.name).toBe('ticket');
    await expect(readTable(session, 'shop', ref('missing'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('readTables on MariaDB', () => {
  it("reads incoming keys from InnoDB's catalog once, matching names without case as InnoDB does", async () => {
    const data = schema(2);
    data.INNODB_SYS_FOREIGN = data.INNODB_SYS_FOREIGN.map(([to, id, from]) => [
      to?.toUpperCase() ?? null,
      id ?? null,
      from ?? null,
    ]);
    const { sent, session } = fakeSession(data, 'mariadb');
    const [customers] = await readTables(session, 'shop', null);
    expect(customers?.referencedBy.map((r) => r.table)).toEqual(['orders', 'extra_0', 'extra_1']);
    expect(sent.filter((sql) => sql.includes('INNODB_SYS_FOREIGN'))).toHaveLength(2);
    expect(sent.some((sql) => sql.includes('WHERE REFERENCED_TABLE_SCHEMA'))).toBe(false);
  });
});
