import type {
  ColumnDefinition,
  ObjectRef,
  StructureOperation,
  TableChange,
  TableDefinition,
} from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDuckdbDialect } from '../src/dialect';
import { connectDuckdb, type DuckdbSession } from '../src/session';
import { params, run } from './support';

// WP 5.4 plan §2.9: Dialect.structure on DuckDB. Every supported operation applies to a real database and introspects
// back; the ones DuckDB can't do on an existing table are refused before anything runs.

const dialect = createDuckdbDialect();
const signal = new AbortController().signal;
let session: DuckdbSession;
beforeAll(async () => {
  session = await connectDuckdb(params(), signal);
});
afterAll(() => session.close());

const ref = (name: string, kind: ObjectRef['kind'] = 'table'): ObjectRef => ({
  connectionId: 'c',
  database: 'memory',
  schema: 'main',
  name,
  kind,
});

const column = (name: string, dataType: string, extra: Partial<ColumnDefinition> = {}): ColumnDefinition => ({
  name,
  dataType,
  nullable: true,
  default: { kind: 'none' },
  autoIncrement: false,
  comment: null,
  collation: null,
  ...extra,
});

const table = (name: string, extra: Partial<TableDefinition> = {}): TableDefinition => ({
  database: 'memory',
  schema: 'main',
  name,
  columns: [column('id', 'INTEGER', { nullable: false }), column('name', 'VARCHAR')],
  primaryKey: ['id'],
  indexes: [],
  foreignKeys: [],
  checks: [],
  uniques: [],
  comment: null,
  options: {},
  ...extra,
});

async function apply(op: StructureOperation): Promise<string[]> {
  const current = op.kind === 'alterTable' ? await session.introspector.table(op.ref) : null;
  const { statements, warnings, transactional } = await dialect.structure(op, current);
  expect(transactional).toBe(true);
  for (const sql of statements) await run(session, sql);
  return warnings;
}

const alter = (name: string, ...changes: TableChange[]) =>
  apply({ kind: 'alterTable', ref: ref(name), changes });

describe('createTable', () => {
  it('creates a table with its keys, checks, indexes and comments', async () => {
    await apply({
      kind: 'createTable',
      table: table('customers', {
        columns: [
          column('id', 'INTEGER', { nullable: false }),
          column('email', 'VARCHAR', { nullable: false, comment: 'Where receipts go' }),
          column('score', 'DECIMAL(10,2)', { default: { kind: 'literal', value: 0 } }),
          column('code', 'VARCHAR', { collation: 'nocase' }),
        ],
        uniques: [{ name: null, columns: ['email'] }],
        checks: [{ name: 'score_positive', expression: 'score >= 0' }],
        indexes: [{ name: 'customers_code', columns: [{ name: 'code', order: 'desc' }], unique: false }],
        comment: "Customers' table",
      }),
    });
    const s = await session.introspector.table(ref('customers'));
    expect(s.primaryKey).toEqual(['id']);
    expect(s.uniques.map((u) => u.columns)).toEqual([['email']]);
    expect(s.checks.map((c) => c.expression)).toEqual([expect.stringContaining('score')]);
    expect(s.indexes.map((i) => i.name)).toEqual(['customers_code']);
    expect(s.comment).toBe("Customers' table");
    expect(s.columns.find((c) => c.name === 'email')?.comment).toBe('Where receipts go');
  });

  it('writes a foreign key without the actions DuckDB refuses, and says so', async () => {
    const warnings = await apply({
      kind: 'createTable',
      table: table('orders', {
        columns: [column('id', 'INTEGER', { nullable: false }), column('customer_id', 'INTEGER')],
        foreignKeys: [
          {
            name: null,
            columns: ['customer_id'],
            referencedSchema: 'main',
            referencedTable: 'customers',
            referencedColumns: ['id'],
            onUpdate: 'noAction',
            onDelete: 'cascade',
          },
        ],
      }),
    });
    expect(warnings).toEqual([expect.stringContaining('ON DELETE CASCADE')]);
    const s = await session.introspector.table(ref('orders'));
    expect(s.foreignKeys.map((f) => f.referencedTable)).toEqual(['customers']);
  });

  it('gives an auto-increment column a sequence of its own', async () => {
    await apply({
      kind: 'createTable',
      table: table('counters', {
        columns: [column('id', 'BIGINT', { nullable: false, autoIncrement: true })],
      }),
    });
    await run(session, 'INSERT INTO counters DEFAULT VALUES');
    await run(session, 'INSERT INTO counters DEFAULT VALUES');
    expect((await run(session, 'SELECT id FROM counters ORDER BY id')).rows).toEqual([[1], [2]]);
  });
});

describe('alterTable', () => {
  it('adds, changes, renames and drops columns on a table with no index', async () => {
    await apply({ kind: 'createTable', table: table('plain') });
    await alter('plain', { kind: 'addColumn', column: column('n', 'INTEGER') });
    await alter('plain', {
      kind: 'alterColumn',
      name: 'n',
      column: column('n', 'BIGINT', {
        nullable: false,
        default: { kind: 'literal', value: 5 },
        comment: 'count',
      }),
    });
    let s = await session.introspector.table(ref('plain'));
    expect(s.columns.find((c) => c.name === 'n')).toMatchObject({
      dataType: 'BIGINT',
      nullable: false,
      default: '5',
      comment: 'count',
    });
    await alter('plain', { kind: 'renameColumn', name: 'n', newName: 'm' });
    await alter('plain', { kind: 'dropColumn', name: 'm' });
    s = await session.introspector.table(ref('plain'));
    expect(s.columns.map((c) => c.name)).toEqual(['id', 'name']);
  });

  it('adds and drops an index, sets a comment, and adds a primary key to a table without one', async () => {
    await apply({ kind: 'createTable', table: table('keyless', { primaryKey: null }) });
    await alter('keyless', { kind: 'setPrimaryKey', columns: ['id'] });
    await alter('keyless', {
      kind: 'addIndex',
      index: { name: null, columns: [{ name: 'name' }], unique: true },
    });
    await alter('keyless', { kind: 'setComment', comment: 'probe' });
    let s = await session.introspector.table(ref('keyless'));
    expect(s.primaryKey).toEqual(['id']);
    expect(s.indexes.map((i) => [i.name, i.unique])).toEqual([['keyless_name_idx', true]]);
    expect(s.comment).toBe('probe');
    await alter('keyless', { kind: 'dropIndex', name: 'keyless_name_idx' });
    s = await session.introspector.table(ref('keyless'));
    expect(s.indexes).toEqual([]);
  });

  it('warns about a table with an index, and the change then fails with DuckDB’s dependency hint', async () => {
    await apply({
      kind: 'createTable',
      table: table('indexed', {
        indexes: [{ name: 'indexed_name', columns: [{ name: 'name' }], unique: false }],
      }),
    });
    const current = await session.introspector.table(ref('indexed'));
    const rename = await dialect.structure(
      {
        kind: 'alterTable',
        ref: ref('indexed'),
        changes: [{ kind: 'renameColumn', name: 'name', newName: 'label' }],
      },
      current,
    );
    expect(rename.warnings).toEqual([expect.stringContaining('Drop the index first')]);
    await expect(run(session, rename.statements[0]!)).rejects.toMatchObject({
      hint: expect.stringContaining('index') as string,
    });
    const add = await dialect.structure(
      {
        kind: 'alterTable',
        ref: ref('indexed'),
        changes: [{ kind: 'addColumn', column: column('x', 'INTEGER') }],
      },
      current,
    );
    expect(add.warnings).toEqual([]);
  });

  it('refuses what DuckDB can’t do on an existing table, before anything runs', async () => {
    const refused: TableChange[] = [
      {
        kind: 'addForeignKey',
        foreignKey: {
          name: null,
          columns: ['id'],
          referencedSchema: 'main',
          referencedTable: 'customers',
          referencedColumns: ['id'],
          onUpdate: 'noAction',
          onDelete: 'noAction',
        },
      },
      { kind: 'dropForeignKey', name: 'fk' },
      { kind: 'addCheck', name: null, expression: 'id > 0' },
      { kind: 'dropCheck', name: 'c' },
      { kind: 'addUnique', name: null, columns: ['name'] },
      { kind: 'dropUnique', name: 'u' },
      { kind: 'setPrimaryKey', columns: null },
    ];
    const current = await session.introspector.table(ref('plain'));
    for (const change of refused)
      expect(
        () => dialect.structure({ kind: 'alterTable', ref: ref('plain'), changes: [change] }, current),
        change.kind,
      ).toThrow(
        expect.objectContaining({
          code: 'UNSUPPORTED',
          hint: expect.stringContaining('copy the rows') as string,
        }),
      );
    expect(() => dialect.structure({ kind: 'createDatabase', name: 'x', options: {} }, null)).toThrow(
      expect.objectContaining({ code: 'UNSUPPORTED' }),
    );
    expect(() =>
      dialect.structure({ kind: 'renameObject', ref: ref('s', 'sequence'), newName: 't' }, null),
    ).toThrow(expect.objectContaining({ code: 'UNSUPPORTED' }));
    expect(() =>
      dialect.structure(
        {
          kind: 'alterTable',
          ref: ref('plain'),
          changes: [
            {
              kind: 'addIndex',
              index: { name: null, columns: [{ name: 'id' }], unique: false, where: 'id > 1' },
            },
          ],
        },
        current,
      ),
    ).toThrow(expect.objectContaining({ code: 'UNSUPPORTED' }));
  });
});

describe('other operations', () => {
  it('renames, truncates and drops objects, and creates a schema', async () => {
    await apply({ kind: 'createSchema', database: 'memory', name: 'archive' });
    await run(session, 'CREATE TABLE archive.old (a INTEGER)');
    await run(session, 'INSERT INTO archive.old VALUES (1)');
    await apply({
      kind: 'truncateTable',
      ref: { ...ref('old'), schema: 'archive' },
      restartIdentity: false,
      cascade: false,
    });
    expect((await run(session, 'SELECT count(*) FROM archive.old')).rows).toEqual([[0]]);
    await apply({ kind: 'renameObject', ref: { ...ref('old'), schema: 'archive' }, newName: 'older' });
    await run(session, 'CREATE VIEW v AS SELECT 1 AS x');
    await apply({ kind: 'renameObject', ref: ref('v', 'view'), newName: 'w' });
    await apply({ kind: 'dropObject', ref: ref('w', 'view'), cascade: false });
    await apply({ kind: 'dropObject', ref: { ...ref('archive', 'schema'), schema: null }, cascade: true });
    const names = (await session.introspector.objects({ database: 'memory', schema: null })).map(
      (n) => n.ref.name,
    );
    expect(names).not.toContain('older');
    expect(names).not.toContain('w');
  });

  it('refuses truncate options DuckDB has no syntax for', () => {
    expect(() =>
      dialect.structure(
        { kind: 'truncateTable', ref: ref('plain'), restartIdentity: true, cascade: false },
        null,
      ),
    ).toThrow(expect.objectContaining({ code: 'UNSUPPORTED' }));
  });
});
