import type { DiffOptions, TableStructure } from '@suite/contracts';
import { createFakeDialect } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { compareModels } from '#core/diff/compare';
import type { ScopeModel } from '#core/diff/model';
import { col, OPTIONS, scope, summary, table, tableRef } from './models';

// compareModels (WP 5.12 §2.3): one item per difference, children under their table, destructive where the target
// loses data, and every ignore flag hiding exactly its difference.

const dialect = createFakeDialect();

const id = col('id', 'integer', { nullable: false, isPrimaryKey: true });

const orders = (overrides: Partial<TableStructure> = {}, schema = 'public') =>
  table('orders', [id, col('total', 'numeric(10,2)'), col('note', 'character varying(255)')], {
    schema,
    primaryKey: ['id'],
    indexes: [
      {
        name: 'orders_pkey',
        columns: [{ name: 'id', expression: null, order: null }],
        unique: true,
        primary: true,
        method: 'btree',
        where: null,
      },
    ],
    ...overrides,
  });

const compare = (source: ScopeModel, target: ScopeModel, options: Partial<DiffOptions> = {}) =>
  compareModels(source, target, { ...OPTIONS, ...options }, dialect);

const index = (name: string, columns: string[], unique = false) => ({
  name,
  columns: columns.map((c) => ({ name: c, expression: null, order: null })),
  unique,
  primary: false,
  method: 'btree',
  where: null,
});

const fk = (name: string, onDelete: 'cascade' | 'noAction' = 'noAction') => ({
  name,
  columns: ['customer_id'],
  referencedSchema: 'public',
  referencedTable: 'customers',
  referencedColumns: ['id'],
  onUpdate: 'noAction' as const,
  onDelete,
});

describe('tables', () => {
  it('finds added, removed and changed tables, in name order', async () => {
    const source = scope('public', { tables: [table('audit', [id]), orders({ comment: 'Orders' })] });
    const target = scope('public', { tables: [orders(), table('legacy', [id])] });
    expect(summary((await compare(source, target)).items)).toEqual([
      'table:added:audit',
      'table:removed:legacy',
      'table:changed:orders',
    ]);
  });

  it('sees nothing between identical scopes, in different schemas', async () => {
    const source = scope('staging', { tables: [orders({}, 'staging')] });
    const target = scope('public', { tables: [orders()] });
    expect((await compare(source, target)).items).toEqual([]);
  });

  it('lists a changed table’s columns, each added, dropped or altered, under the table', async () => {
    const source = scope('public', {
      tables: [orders({ columns: [id, col('total', 'numeric(12,2)'), col('placed_at', 'timestamp')] })],
    });
    const { items } = await compare(source, scope('public', { tables: [orders()] }));
    expect(summary(items)).toEqual([
      'table:changed:orders',
      'column:removed:note',
      'column:added:placed_at',
      'column:changed:total',
    ]);
    const parent = items[0]?.id;
    expect(items.slice(1).every((item) => item.parentId === parent)).toBe(true);
    expect(items.map((i) => i.id)).toEqual(['i1', 'i2', 'i3', 'i4']);
  });

  it('lists indexes, checks, uniques, the primary key, foreign keys and triggers, added, removed and changed', async () => {
    const trigger = (ddl: string) => ({
      table: 'orders',
      ref: tableRef('orders_audit', 'public', 'trigger'),
      ddl,
    });
    const source = scope('public', {
      tables: [
        orders({
          indexes: [
            ...orders().indexes,
            index('orders_total_idx', ['total']),
            index('orders_note_idx', ['note', 'total']),
          ],
          checks: [{ name: 'orders_total_check', expression: 'total >= 0' }],
          uniques: [{ name: 'orders_note_key', columns: ['note', 'id'] }],
          primaryKey: ['id', 'total'],
          foreignKeys: [fk('orders_customer_fk', 'cascade')],
        }),
      ],
      triggers: [trigger('CREATE TRIGGER orders_audit AFTER INSERT ON orders EXECUTE FUNCTION audit()')],
    });
    const target = scope('public', {
      tables: [
        orders({
          indexes: [
            ...orders().indexes,
            index('orders_old_idx', ['note']),
            index('orders_note_idx', ['note']),
          ],
          checks: [{ name: 'orders_total_check', expression: 'total > 0' }],
          uniques: [{ name: 'orders_note_key', columns: ['note'] }],
          foreignKeys: [fk('orders_customer_fk'), fk('orders_gone_fk')],
        }),
      ],
      triggers: [trigger('CREATE TRIGGER orders_audit AFTER UPDATE ON orders EXECUTE FUNCTION audit()')],
    });
    expect(summary((await compare(source, target)).items)).toEqual([
      'table:changed:orders',
      'index:changed:orders_note_idx',
      'index:removed:orders_old_idx',
      'index:added:orders_total_idx',
      'constraint:changed:orders_note_key',
      'constraint:changed:orders_total_check',
      'constraint:changed:primary key',
      'foreignKey:changed:orders_customer_fk',
      'foreignKey:removed:orders_gone_fk',
      'trigger:changed:orders_audit',
    ]);
  });

  it('lists an added table’s foreign keys and triggers as items of their own, but not its columns', async () => {
    const source = scope('public', {
      tables: [orders({ foreignKeys: [fk('orders_customer_fk')] })],
      triggers: [{ table: 'orders', ref: tableRef('t1', 'public', 'trigger'), ddl: 'CREATE TRIGGER t1 …' }],
    });
    const { items } = await compare(source, scope('public'));
    expect(summary(items)).toEqual([
      'table:added:orders',
      'foreignKey:added:orders_customer_fk',
      'trigger:added:t1',
    ]);
    expect(items[1]?.parentId).toBe('i1');
  });
});

describe('unique constraints', () => {
  const shapes: [string, Partial<TableStructure>, string][] = [
    // Postgres and MySQL list a unique constraint as an index too; SQLite doesn't, and names it itself.
    ['Postgres', { uniques: [{ name: 'k', columns: ['note'] }], indexes: [index('k', ['note'], true)] }, 'k'],
    [
      'MySQL',
      { uniques: [{ name: 'note', columns: ['note'] }], indexes: [index('note', ['note'], true)] },
      'note',
    ],
    ['SQLite', { uniques: [{ name: 'sqlite_autoindex_orders_1', columns: ['note'] }] }, 'UNIQUE (note)'],
  ];
  for (const [engine, shape, name] of shapes)
    it(`appear once, as a constraint, never also as an index (${engine})`, async () => {
      const { items } = await compare(
        scope('public', { tables: [orders(shape)] }),
        scope('public', { tables: [orders()] }),
      );
      expect(summary(items)).toEqual(['table:changed:orders', `constraint:added:${name}`]);
    });
});

describe('ignore flags', () => {
  const differs = async (
    a: Partial<TableStructure>,
    b: Partial<TableStructure>,
    options: Partial<DiffOptions>,
  ) =>
    (
      await compare(
        scope('public', { tables: [orders(a)] }),
        scope('public', { tables: [orders(b)] }),
        options,
      )
    ).items.length > 0;

  it('ignoreComments hides table and column comments, and only those', async () => {
    const commented = {
      comment: 'x',
      columns: [id, col('total', 'numeric(10,2)', { comment: 'y' }), orders().columns[2]!],
    };
    expect(await differs(commented, {}, { ignoreComments: true })).toBe(false);
    expect(await differs(commented, {}, { ignoreComments: false })).toBe(true);
  });

  it('ignoreColumnOrder hides a reorder', async () => {
    const reordered = { columns: [orders().columns[2]!, id, orders().columns[1]!] };
    expect(await differs(reordered, {}, { ignoreColumnOrder: true })).toBe(false);
    expect(await differs(reordered, {}, { ignoreColumnOrder: false })).toBe(true);
  });

  it('ignoreOwner and ignoreTablespace hide what they say, and give a changed table item otherwise', async () => {
    const a = { info: { owner: 'app', tablespace: 'fast' } };
    const b = { info: { owner: 'admin', tablespace: 'pg_default' } };
    expect(await differs(a, b, { ignoreOwner: true, ignoreTablespace: true })).toBe(false);
    const owner = await compare(
      scope('public', { tables: [orders(a)] }),
      scope('public', { tables: [orders(b)] }),
      {
        ignoreOwner: false,
      },
    );
    expect(summary(owner.items)).toEqual(['table:changed:orders']);
    expect(await differs(a, b, { ignoreTablespace: false })).toBe(true);
  });

  it('ignoreWhitespace hides whitespace in a check and in a view, and nothing else', async () => {
    expect(
      await differs(
        { checks: [{ name: 'c', expression: 'total  >=  0' }] },
        { checks: [{ name: 'c', expression: 'total >= 0' }] },
        {},
      ),
    ).toBe(false);
    expect(
      await differs(
        { checks: [{ name: 'c', expression: 'total  >=  0' }] },
        { checks: [{ name: 'c', expression: 'total >= 0' }] },
        {
          ignoreWhitespace: false,
        },
      ),
    ).toBe(true);
    const view = (ddl: string) => ({ ref: tableRef('v', 'public', 'view'), ddl });
    const views = async (a: string, b: string, ignoreWhitespace: boolean) =>
      (
        await compare(scope('public', { views: [view(a)] }), scope('public', { views: [view(b)] }), {
          ignoreWhitespace,
        })
      ).items;
    expect(await views('CREATE VIEW v AS\n  SELECT 1', 'CREATE VIEW v AS SELECT 1', true)).toEqual([]);
    expect(summary(await views('CREATE VIEW v AS\n  SELECT 1', 'CREATE VIEW v AS SELECT 1', false))).toEqual([
      'view:changed:v',
    ]);
  });

  it('kinds leaves out the kinds not asked for', async () => {
    const source = scope('public', { tables: [orders({ columns: [id] }), table('audit', [id])] });
    const { items } = await compare(source, scope('public', { tables: [orders()] }), { kinds: ['table'] });
    expect(summary(items)).toEqual(['table:added:audit']);
  });
});

describe('renames', () => {
  it('pairs a table and a column the user matched into one changed item each', async () => {
    const source = scope('public', {
      tables: [
        table('purchases', [id, col('notes', 'character varying(255)'), col('total', 'numeric(10,2)')], {
          primaryKey: ['id'],
        }),
      ],
    });
    const target = scope('public', { tables: [orders({ indexes: [] })] });
    const { items } = await compare(source, target, {
      renames: [
        { kind: 'table', table: null, source: 'purchases', target: 'orders' },
        { kind: 'column', table: 'purchases', source: 'notes', target: 'note' },
      ],
    });
    expect(summary(items)).toEqual(['table:changed:purchases', 'column:changed:notes']);
  });
});

describe('destructive', () => {
  const destructive = async (source: ScopeModel, target: ScopeModel) =>
    (await compare(source, target)).items.filter((i) => i.destructive).map((i) => `${i.kind}:${i.name}`);
  const withColumn = (column: ReturnType<typeof col>) =>
    scope('public', { tables: [orders({ columns: [id, orders().columns[1]!, column] })] });

  it('flags a dropped table and a dropped column', async () => {
    expect(await destructive(scope('public'), scope('public', { tables: [orders()] }))).toEqual([
      'table:orders',
    ]);
    expect(
      await destructive(
        scope('public', { tables: [orders({ columns: [id, orders().columns[1]!] })] }),
        scope('public', { tables: [orders()] }),
      ),
    ).toEqual(['column:note']);
  });

  it('flags a narrowed varchar and NOT NULL without a default, not a widened varchar or a new nullable column', async () => {
    const base = withColumn(col('note', 'character varying(255)'));
    expect(await destructive(withColumn(col('note', 'character varying(10)')), base)).toEqual([
      'column:note',
    ]);
    expect(
      await destructive(withColumn(col('note', 'character varying(255)', { nullable: false })), base),
    ).toEqual(['column:note']);
    expect(
      await destructive(
        withColumn(col('note', 'character varying(255)', { nullable: false, default: "''" })),
        base,
      ),
    ).toEqual([]);
    expect(await destructive(withColumn(col('note', 'character varying(500)')), base)).toEqual([]);
    expect(await destructive(withColumn(col('note', 'text')), base)).toEqual([]);
    const added = scope('public', {
      tables: [orders({ columns: [...orders().columns, col('extra', 'integer')] })],
    });
    expect(await destructive(added, scope('public', { tables: [orders()] }))).toEqual([]);
  });

  it('flags MySQL unsigned to signed, and signed to unsigned', async () => {
    const mysql = (column: ReturnType<typeof col>) =>
      scope(null, { tables: [orders({ columns: [id, column] })] }, 'mysql');
    const unsigned = col('n', 'int unsigned', { baseType: 'int' });
    const signed = col('n', 'int', { baseType: 'int' });
    expect(await destructive(mysql(signed), mysql(unsigned))).toEqual(['column:n']);
    expect(await destructive(mysql(unsigned), mysql(signed))).toEqual(['column:n']);
    const big = (type: string) => col('n', type, { baseType: 'bigint' });
    expect(await destructive(mysql(big('bigint')), mysql(big('bigint unsigned')))).toEqual(['column:n']);
  });

  it('flags a MySQL varchar too long for tinytext, and a narrower charset or collation', async () => {
    const mysql = (column: ReturnType<typeof col>) =>
      scope(null, { tables: [orders({ columns: [id, column] })] }, 'mysql');
    const text = (type: string, collation = 'utf8mb4_general_ci') => col('note', type, { collation });
    // Up to 4 bytes a character in utf8mb4; tinytext holds 255 bytes.
    expect(await destructive(mysql(text('tinytext')), mysql(text('varchar(300)')))).toEqual(['column:note']);
    expect(await destructive(mysql(text('tinytext')), mysql(text('varchar(50)')))).toEqual([]);
    expect(await destructive(mysql(text('tinytext')), mysql(text('text')))).toEqual(['column:note']);
    expect(
      await destructive(mysql(text('varchar(100)', 'latin1_swedish_ci')), mysql(text('varchar(100)'))),
    ).toEqual(['column:note']);
    expect(
      await destructive(mysql(text('varchar(100)')), mysql(text('varchar(100)', 'latin1_swedish_ci'))),
    ).toEqual([]);
    expect(
      await destructive(
        mysql(text('varchar(100)', 'utf8mb4_general_ci')),
        mysql(text('varchar(100)', 'utf8mb4_bin')),
      ),
    ).toEqual(['column:note']);
    expect(
      await destructive(
        mysql(text('varchar(100)', 'utf8mb4_bin')),
        mysql(text('varchar(100)', 'utf8mb4_general_ci')),
      ),
    ).toEqual([]);
  });

  it('flags a dropped materialized view, not a dropped view', async () => {
    const view = (name: string, kind: 'view' | 'materializedView') => ({
      ref: tableRef(name, 'public', kind),
      ddl: `CREATE ${kind === 'view' ? '' : 'MATERIALIZED '}VIEW ${name} AS SELECT 1`,
    });
    const target = scope('public', { views: [view('mv', 'materializedView'), view('v', 'view')] });
    expect(await destructive(scope('public'), target)).toEqual(['view:mv']);
  });

  it('flags a removed enum value, not an added one', async () => {
    const type = (values: string[]) => ({ ref: tableRef('status', 'public', 'type'), values, ddl: '' });
    expect(
      await destructive(
        scope('public', { enums: [type(['a'])] }),
        scope('public', { enums: [type(['a', 'b'])] }),
      ),
    ).toEqual(['enum:status']);
    expect(
      await destructive(
        scope('public', { enums: [type(['a', 'b'])] }),
        scope('public', { enums: [type(['a'])] }),
      ),
    ).toEqual([]);
  });
});

describe('ids', () => {
  it('are stable for the same input', async () => {
    const source = scope('public', { tables: [table('a', [id]), table('b', [id])] });
    const run = async () => (await compare(source, scope('public'))).items.map((i) => `${i.id}:${i.name}`);
    expect(await run()).toEqual(await run());
    expect(await run()).toEqual(['i1:a', 'i2:b']);
  });
});
