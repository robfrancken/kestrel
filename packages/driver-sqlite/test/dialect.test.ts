import type {
  ColumnDefinition,
  FilterCondition,
  FilterGroup,
  ObjectRef,
  TableDefinition,
  TableStructure,
} from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { sqliteDescriptor } from '../src';
import { connectSqlite, type SqliteSession } from '../src/session';
import { params, signal } from './support';

// The SQLite dialect (WP 1.3 item 8).

const dialect = sqliteDescriptor.createDialect(null);

const ref = (name: string, kind: ObjectRef['kind'] = 'table'): ObjectRef => ({
  connectionId: '',
  database: null,
  schema: null,
  name,
  kind,
});

const col = (name: string, dataType: string, extra: Partial<ColumnDefinition> = {}): ColumnDefinition => ({
  name,
  dataType,
  nullable: true,
  default: { kind: 'none' },
  autoIncrement: false,
  comment: null,
  collation: null,
  ...extra,
});

const group = (items: FilterGroup['items'], op: 'and' | 'or' = 'and'): FilterGroup => ({
  type: 'group',
  id: 'g',
  enabled: true,
  op,
  items,
});
const cond = (
  column: string,
  operator: FilterCondition['operator'],
  value: FilterCondition['value'] = null,
) => ({ type: 'condition', id: 'c', enabled: true, column, operator, value }) satisfies FilterCondition;

const sessions: SqliteSession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
});

async function rowsOf(session: SqliteSession, sql: string): Promise<unknown[][]> {
  const rows: unknown[][] = [];
  await session.execute(sql, {
    signal: signal(),
    batchSize: 1000,
    onColumns: () => undefined,
    onRows: (batch) => Promise.resolve(void rows.push(...batch)),
  });
  return rows;
}

async function memory(...setup: string[]): Promise<SqliteSession> {
  const session = await connectSqlite(params(), signal());
  sessions.push(session);
  for (const sql of setup) await rowsOf(session, sql);
  return session;
}

describe('identity', () => {
  it('names the engine, sql-tools dialect and formatter language', () => {
    expect(dialect).toMatchObject({
      engine: 'sqlite',
      sqlToolsDialect: 'sqlite',
      formatterLanguage: 'sqlite',
    });
  });

  it('quotes every identifier with " and doubles embedded quotes', () => {
    expect(dialect.quoteIdentifier('plain')).toBe('"plain"');
    expect(dialect.quoteIdentifier('Weird "Name" Tbl')).toBe('"Weird ""Name"" Tbl"');
    expect(dialect.qualify(ref('t'))).toBe('"t"');
    expect(dialect.qualify({ ...ref('t'), database: 'main' })).toBe('"t"');
  });

  it('turns EXPLAIN into EXPLAIN QUERY PLAN', () => {
    expect(dialect.explain('SELECT 1')).toBe('EXPLAIN QUERY PLAN SELECT 1');
  });

  it('binds ? placeholders (WP 5.13)', () => {
    expect(dialect.parameterStyle).toBe('questionMark');
  });

  it('has a type catalog with the affinities and common names', () => {
    const names = dialect.typeCatalog().map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['INTEGER', 'REAL', 'TEXT', 'BLOB', 'NUMERIC', 'BOOLEAN']));
  });
});

describe('literal', () => {
  it.each([
    [null, 'NULL'],
    [true, '1'],
    [false, '0'],
    [42, '42'],
    [-1.5, '-1.5'],
    ["it's", "'it''s'"],
    ['', "''"],
    ['back\\slash', "'back\\slash'"],
    [{ $t: 'bigint', v: '9223372036854775807' }, '9223372036854775807'],
    [{ $t: 'decimal', v: '1.25' }, '1.25'],
    [{ $t: 'date', v: '2026-09-30' }, "'2026-09-30'"],
    [{ $t: 'json', v: '{"a":"b\'c"}' }, `'{"a":"b''c"}'`],
    [{ $t: 'bytes', base64: '3q0=' }, "X'dead'"],
    [{ $t: 'binary', size: 2, hex: 'dead' }, "X'dead'"],
  ] as const)('%j → %s', (value, sql) => {
    expect(dialect.literal(value)).toBe(sql);
  });

  it('writes NUL with char(0), which a quoted literal cannot hold', () => {
    expect(dialect.literal('a\u0000b')).toBe("('a' || char(0) || 'b')");
  });

  it('writes infinities as out-of-range reals', () => {
    expect(dialect.literal(Number.POSITIVE_INFINITY)).toBe('9e999');
    expect(dialect.literal(Number.NEGATIVE_INFINITY)).toBe('-9e999');
  });

  it('rejects values it cannot write exactly with INVALID_INPUT', () => {
    expect(() => dialect.literal(Number.NaN)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    expect(() => dialect.literal({ $t: 'binary', size: 100, hex: 'ab' })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => dialect.literal({ $t: 'array', v: [1] })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });

  it('writes { $default: true } as the column default, or NULL', () => {
    const column = { default: "'x'" } as Parameters<typeof dialect.literal>[1];
    expect(dialect.literal({ $default: true }, column)).toBe("'x'");
    expect(dialect.literal({ $default: true })).toBe('NULL');
  });

  it('round-trips adversarial text through SQLite', async () => {
    const session = await memory();
    for (const value of ["it's", 'a\u0000b', '🦄 表格', 'x'.repeat(100_000), "\\' OR 1=1 --"]) {
      expect(await rowsOf(session, `SELECT ${dialect.literal(value)}`)).toEqual([[value]]);
    }
  });
});

describe('select and count', () => {
  it('writes SELECT with columns, filters, sort, LIMIT and OFFSET', () => {
    const sql = dialect.select({
      ref: ref('t'),
      columns: ['a', 'b'],
      filters: group([cond('a', 'eq', 1), cond('b', 'isNull')]),
      sort: [
        { column: 'a', direction: 'asc' },
        { column: 'b', direction: 'desc' },
      ],
      limit: 10,
      offset: 20,
    });
    expect(sql).toBe(
      'SELECT "a", "b" FROM "t" WHERE ("a" = 1 AND "b" IS NULL) ORDER BY "a" ASC, "b" DESC LIMIT 10 OFFSET 20',
    );
  });

  it('writes * and no WHERE for no filter or an empty group', () => {
    const q = { ref: ref('t'), columns: null, sort: [], limit: 5, offset: 0 };
    expect(dialect.select({ ...q, filters: null })).toBe('SELECT * FROM "t" LIMIT 5 OFFSET 0');
    expect(dialect.select({ ...q, filters: group([]) })).toBe('SELECT * FROM "t" LIMIT 5 OFFSET 0');
  });

  it('writes COUNT(*) with the same WHERE', () => {
    expect(dialect.count({ ref: ref('t'), filters: group([cond('a', 'gt', 3)]) })).toBe(
      'SELECT COUNT(*) FROM "t" WHERE ("a" > 3)',
    );
  });

  it("writes contains with LIKE … ESCAPE '\\', escaping wildcards in the value", () => {
    expect(dialect.count({ ref: ref('t'), filters: group([cond('a', 'contains', '50%_\\')]) })).toBe(
      `SELECT COUNT(*) FROM "t" WHERE ("a" LIKE '%50\\%\\_\\\\%' ESCAPE '\\')`,
    );
  });

  // SQLite's LIKE folds case for ASCII letters only (https://sqlite.org/lang_expr.html#like): documented in the README.
  it('matches contains case-insensitively for ASCII, but not for other letters', async () => {
    const session = await memory(
      'CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)',
      "INSERT INTO t (name) VALUES ('Beta'), ('ÉCOLE'), ('école')",
    );
    const ids = async (value: string) =>
      (
        await rowsOf(
          session,
          await dialect.select({
            ref: ref('t'),
            columns: ['id'],
            filters: group([cond('name', 'contains', value)]),
            sort: [{ column: 'id', direction: 'asc' }],
            limit: 10,
            offset: 0,
          }),
        )
      ).map((row) => row[0]);
    expect(await ids('ET')).toEqual([1]);
    expect(await ids('école')).toEqual([3]);
    expect(await ids('ÉCOLE')).toEqual([2]);
  });

  it('writes isTrue/isFalse as 1/0, in/notIn lists, between and raw SQL', () => {
    const where = (c: FilterCondition) => dialect.count({ ref: ref('t'), filters: group([c]) });
    expect(where(cond('f', 'isTrue'))).toContain('("f" = 1)');
    expect(where(cond('f', 'isFalse'))).toContain('("f" = 0)');
    expect(where(cond('n', 'in', [1, 2]))).toContain('("n" IN (1, 2))');
    expect(where(cond('n', 'in', []))).toContain('(0)');
    expect(where(cond('n', 'notIn', []))).toContain('(1)');
    expect(where(cond('n', 'between', [1, 5]))).toContain('("n" BETWEEN 1 AND 5)');
    expect(where({ ...cond('n', 'raw'), column: null, rawSql: '"n" > 2' })).toContain('(("n" > 2))');
  });
});

describe('rowChanges', () => {
  const structure = {
    columns: [{ name: 'id' }, { name: 'name', default: "'anon'" }],
  } as unknown as TableStructure;

  it('writes INSERT, UPDATE and DELETE by key, with RETURNING * when asked', () => {
    expect(
      dialect.rowChanges({
        ref: ref('t'),
        structure,
        keyColumns: ['id'],
        returning: true,
        changes: [
          { op: 'insert', values: { id: 1, name: "o'brien" } },
          { op: 'update', key: { id: 1 }, set: { name: null } },
          { op: 'delete', key: { id: 1 } },
        ],
      }),
    ).toEqual([
      `INSERT INTO "t" ("id", "name") VALUES (1, 'o''brien') RETURNING *`,
      'UPDATE "t" SET "name" = NULL WHERE "id" = 1 RETURNING *',
      'DELETE FROM "t" WHERE "id" = 1 RETURNING *',
    ]);
  });

  it('leaves default columns out of INSERT, and uses DEFAULT VALUES when nothing is left', () => {
    expect(
      dialect.rowChanges({
        ref: ref('t'),
        structure,
        keyColumns: ['id'],
        returning: false,
        changes: [
          { op: 'insert', values: { id: 2, name: { $default: true } } },
          { op: 'insert', values: { id: { $default: true } } },
          { op: 'update', key: { id: null }, set: { name: { $default: true } } },
        ],
      }),
    ).toEqual([
      'INSERT INTO "t" ("id") VALUES (2)',
      'INSERT INTO "t" DEFAULT VALUES',
      `UPDATE "t" SET "name" = 'anon' WHERE "id" IS NULL`,
    ]);
  });
});

describe('structure', () => {
  const table: TableDefinition = {
    database: null,
    schema: null,
    name: 'people',
    columns: [
      col('id', 'INTEGER', { nullable: false, autoIncrement: true }),
      col('email', 'TEXT', { nullable: false, comment: 'login */ name' }),
      col('age', 'INTEGER', { default: { kind: 'literal', value: 0 } }),
      col('nick', 'TEXT', { collation: 'NOCASE', default: { kind: 'expression', sql: "lower('X')" } }),
    ],
    primaryKey: ['id'],
    indexes: [{ name: null, columns: [{ name: 'age', order: 'desc' }], unique: false, where: 'age > 0' }],
    foreignKeys: [],
    checks: [{ name: 'adult', expression: 'age >= 18' }],
    uniques: [{ name: null, columns: ['email'] }],
    comment: 'Everyone',
    options: {},
  };

  it('creates a table with comments, keys, checks and indexes, in one transaction', async () => {
    const { statements, warnings, transactional } = await dialect.structure(
      { kind: 'createTable', table },
      null,
    );
    expect(transactional).toBe(true);
    expect(warnings).toEqual([]);
    expect(statements).toEqual([
      [
        'CREATE TABLE "people" ( /* Everyone */',
        '  "id" INTEGER NOT NULL PRIMARY KEY,',
        '  "email" TEXT NOT NULL /* login *\\/ name */,',
        '  "age" INTEGER DEFAULT 0,',
        `  "nick" TEXT DEFAULT (lower('X')) COLLATE "NOCASE",`,
        '  UNIQUE ("email"),',
        '  CONSTRAINT "adult" CHECK (age >= 18)',
        ')',
      ].join('\n'),
      'CREATE INDEX "people_age_idx" ON "people" ("age" DESC) WHERE age > 0',
    ]);
  });

  it('creates a table SQLite accepts and introspects back the same way', async () => {
    const session = await memory(
      ...(await dialect.structure({ kind: 'createTable', table }, null)).statements,
    );
    const read = await session.introspector.table(ref('people'));
    expect(read.comment).toBe('Everyone');
    expect(read.columns.map((c) => [c.name, c.comment, c.autoIncrement])).toEqual([
      ['id', null, true],
      ['email', 'login */ name', false],
      ['age', null, false],
      ['nick', null, false],
    ]);
    expect(read.checks).toEqual([{ name: 'adult', expression: 'age >= 18' }]);
    expect(read.uniques.map((u) => u.columns)).toEqual([['email']]);
    expect(read.indexes.map((i) => i.name)).toEqual(['people_age_idx']);
  });

  it('uses native ALTER TABLE for renames, adding and dropping columns, and indexes', async () => {
    const current = { ...tableStructure(), ref: ref('people') };
    const alter = async (changes: Parameters<typeof dialect.structure>[0]) =>
      dialect.structure(changes, current);
    expect(await alter({ kind: 'renameObject', ref: ref('people'), newName: 'persons' })).toEqual({
      statements: ['ALTER TABLE "people" RENAME TO "persons"'],
      warnings: [],
      transactional: true,
    });
    expect(
      (
        await alter({
          kind: 'alterTable',
          ref: ref('people'),
          changes: [
            { kind: 'renameColumn', name: 'nick', newName: 'nickname' },
            { kind: 'addColumn', column: col('note', 'TEXT') },
            { kind: 'dropColumn', name: 'nick' },
            { kind: 'addIndex', index: { name: 'i', columns: [{ name: 'note' }], unique: true } },
            { kind: 'dropIndex', name: 'old_idx' },
          ],
        })
      ).statements,
    ).toEqual([
      'ALTER TABLE "people" RENAME COLUMN "nick" TO "nickname"',
      'ALTER TABLE "people" ADD COLUMN "note" TEXT',
      'ALTER TABLE "people" DROP COLUMN "nick"',
      'CREATE UNIQUE INDEX "i" ON "people" ("note")',
      'DROP INDEX "old_idx"',
    ]);
  });

  it('rebuilds for changes ALTER TABLE cannot make, outside a transaction, with a warning', async () => {
    const current = { ...tableStructure(), ref: ref('people') };
    const { statements, warnings, transactional } = await dialect.structure(
      {
        kind: 'alterTable',
        ref: ref('people'),
        changes: [{ kind: 'addCheck', name: 'c', expression: 'age > 1' }],
      },
      current,
    );
    expect(transactional).toBe(false);
    expect(warnings).toEqual([expect.stringMatching(/rebuild/i)]);
    // Hunt 8 F3: a failed step is rolled back and foreign keys turned back on by the app, not by the user.
    expect(warnings[0]).toMatch(/rolled back/);
    expect(warnings[0]).not.toMatch(/reconnect|run ROLLBACK/);
    expect(statements[0]).toBe('PRAGMA foreign_keys = OFF');
    expect(statements[1]).toBe('BEGIN');
    expect(statements[2]).toMatch(/^CREATE TABLE "new_people" \(/);
    expect(statements).toContain('INSERT INTO "new_people" ("id", "nick") SELECT "id", "nick" FROM "people"');
    expect(statements).toContain('DROP TABLE "people"');
    expect(statements).toContain('ALTER TABLE "new_people" RENAME TO "people"');
    expect(statements.slice(-5)).toEqual([
      'CREATE TEMP TABLE "suite_foreign_key_check" ("violations" INTEGER CHECK ("violations" = 0))',
      'INSERT INTO temp."suite_foreign_key_check" SELECT count(*) FROM pragma_foreign_key_check',
      'DROP TABLE temp."suite_foreign_key_check"',
      'COMMIT',
      'PRAGMA foreign_keys = ON',
    ]);
  });

  it('refuses a rename that would ride a rebuild when something else uses the column', async () => {
    const base = { ...tableStructure(), ref: ref('people') };
    const changes = (name: string) => [
      { kind: 'renameColumn' as const, name, newName: 'renamed' },
      { kind: 'addCheck' as const, name: null, expression: 'id > 0' },
    ];
    const used: TableStructure[] = [
      { ...base, checks: [{ name: 'c', expression: 'length(nick) > 1' }] },
      {
        ...base,
        triggers: [
          {
            name: 't',
            timing: 'AFTER',
            events: ['UPDATE'],
            definition: 'CREATE TRIGGER t AFTER UPDATE ON people BEGIN SELECT NEW.nick; END',
            enabled: true,
          },
        ],
      },
      { ...base, referencedBy: [{ schema: null, table: 'child', name: 'fk', columns: ['person_nick'] }] },
    ];
    for (const current of used)
      expect(() =>
        dialect.structure({ kind: 'alterTable', ref: ref('people'), changes: changes('nick') }, current),
      ).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    // The same rename on its own is a native ALTER TABLE, which rewrites every reference itself.
    expect(
      (
        await dialect.structure(
          {
            kind: 'alterTable',
            ref: ref('people'),
            changes: [{ kind: 'renameColumn', name: 'nick', newName: 'n' }],
          },
          used[0] ?? base,
        )
      ).transactional,
    ).toBe(true);
  });

  it('rebuilds a column that is indexed instead of dropping it natively', async () => {
    const current = {
      ...tableStructure(),
      indexes: [
        {
          name: 'nick_idx',
          columns: [{ name: 'nick', expression: null, order: 'asc' as const }],
          unique: false,
          primary: false,
          method: null,
          where: null,
        },
      ],
    };
    const result = await dialect.structure(
      { kind: 'alterTable', ref: ref('people'), changes: [{ kind: 'dropColumn', name: 'nick' }] },
      current,
    );
    expect(result.transactional).toBe(false);
  });

  it('drops objects, truncates, and refuses what SQLite does not have', async () => {
    expect(
      (await dialect.structure({ kind: 'dropObject', ref: ref('v', 'view'), cascade: false }, null))
        .statements,
    ).toEqual(['DROP VIEW "v"']);
    expect(
      (
        await dialect.structure(
          { kind: 'truncateTable', ref: ref('t'), restartIdentity: false, cascade: false },
          null,
        )
      ).statements,
    ).toEqual(['DELETE FROM "t"']);
    expect(() => dialect.structure({ kind: 'createSchema', database: null, name: 's' }, null)).toThrow(
      expect.objectContaining({ code: 'UNSUPPORTED' }),
    );
  });

  it('is deterministic', () => {
    const op = { kind: 'createTable' as const, table };
    expect(dialect.structure(op, null)).toEqual(dialect.structure(structuredClone(op), null));
  });
});

/** A two-column table as the introspector reports it. */
function tableStructure(): TableStructure {
  const column = (name: string, dataType: string, ordinal: number, pk = false) => ({
    name,
    ordinal,
    dataType,
    baseType: dataType.toLowerCase(),
    length: null,
    precision: null,
    scale: null,
    nullable: !pk,
    default: null,
    autoIncrement: pk,
    identity: null,
    generated: null,
    comment: null,
    collation: null,
    enumValues: null,
    isPrimaryKey: pk,
    foreignKey: null,
  });
  return {
    ref: ref('people'),
    columns: [column('id', 'INTEGER', 1, true), column('nick', 'TEXT', 2)],
    primaryKey: ['id'],
    indexes: [],
    foreignKeys: [],
    referencedBy: [],
    checks: [],
    uniques: [],
    triggers: [],
    comment: null,
    info: {},
    definition: null,
  };
}
