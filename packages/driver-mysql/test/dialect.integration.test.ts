import { randomBytes } from 'node:crypto';

import type { CellValue, ColumnDefinition, FilterGroup, ObjectRef, TableChange } from '@suite/contracts';
import type { Dialect, ExecuteOptions } from '@suite/driver-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMysql, type MysqlSession } from '../src/connect';
import { mariadbDescriptor, mysqlDescriptor } from '../src/descriptor';
import { createMysqlDialect } from '../src/dialect';
import { asRoot, params, SERVERS, type TestServer } from './servers';

// WP 1.2 item 10 against the Docker servers: literals with NO_BACKSLASH_ESCAPES off and on (acceptance criterion
// 4), case-insensitive contains under a binary collation, MariaDB's RETURNING, and structure changes that run.

const ADVERSARIAL = [
  "it's 'quoted'",
  'say "hi"',
  'C:\\path\\to\\ \\n \\\\',
  "\\' OR 1=1 --",
  "\\'); DROP TABLE x; --",
  'a\u0000b',
  'line\nbreak\r\ttab\u001a',
  '🦄 unicorn 👩‍💻',
  '表格データ 데이터',
  '%_!',
];

async function rows(session: MysqlSession, sql: string): Promise<CellValue[][]> {
  const out: CellValue[][] = [];
  const options: ExecuteOptions = {
    signal: new AbortController().signal,
    batchSize: 1000,
    onColumns: () => undefined,
    onRows: (batch) => {
      out.push(...batch);
      return Promise.resolve();
    },
  };
  await session.execute(sql, options);
  return out;
}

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

describe.each(SERVERS)('dialect: $label', (server: TestServer) => {
  const database = `suite_dialect_${randomBytes(3).toString('hex')}`;
  const descriptor = server.flavor === 'mariadb' ? mariadbDescriptor : mysqlDescriptor;
  let session: MysqlSession;
  let dialect: Dialect;
  const ref = (name: string): ObjectRef => ({
    connectionId: '',
    database,
    schema: null,
    name,
    kind: 'table',
  });
  const run = async (statements: string[]) => {
    for (const sql of statements) await rows(session, sql);
  };

  beforeAll(async () => {
    await asRoot(server, [`CREATE DATABASE \`${database}\``]);
    session = await connectMysql(params(server, { database }), new AbortController().signal, server.flavor);
    dialect = descriptor.createDialect(session.server);
  });
  afterAll(async () => {
    await session?.close();
    await asRoot(server, [`DROP DATABASE IF EXISTS \`${database}\``]);
  });

  for (const noBackslashEscapes of [false, true]) {
    it(`round-trips adversarial literals with NO_BACKSLASH_ESCAPES ${noBackslashEscapes ? 'on' : 'off'}`, async () => {
      // The session reads its sql_mode again after each SET, so the mode to go back to is read first.
      const original = session.server.sqlMode;
      const modes = original.split(',').filter((m) => m !== '' && m !== 'NO_BACKSLASH_ESCAPES');
      if (noBackslashEscapes) modes.push('NO_BACKSLASH_ESCAPES');
      await rows(session, `SET SESSION sql_mode = '${modes.join(',')}'`);
      try {
        const d = createMysqlDialect({
          flavor: server.flavor,
          version: session.server.versionNumber,
          noBackslashEscapes,
        });
        for (const value of [...ADVERSARIAL, 'x'.repeat(1_000_000)]) {
          const [[read] = []] = await rows(session, `SELECT ${d.literal(value)} AS v`);
          expect(read).toBe(value);
        }
        const [[read] = []] = await rows(
          session,
          `SELECT HEX(${d.literal({ $t: 'bytes', base64: 'AP8Q' })})`,
        );
        expect(read).toBe('00FF10');
      } finally {
        await rows(session, `SET SESSION sql_mode = ${dialect.literal(original)}`);
      }
    });
  }

  it('writes literals for no session that read the same under every sql_mode (ROB-100)', async () => {
    const portable = descriptor.createDialect(null);
    const original = session.server.sqlMode;
    const others = original
      .split(',')
      .filter((m) => m !== '' && m !== 'NO_BACKSLASH_ESCAPES' && m !== 'ANSI_QUOTES');
    try {
      for (const extra of [
        [],
        ['NO_BACKSLASH_ESCAPES'],
        ['ANSI_QUOTES'],
        ['ANSI_QUOTES', 'NO_BACKSLASH_ESCAPES'],
      ]) {
        await rows(session, `SET SESSION sql_mode = '${[...others, ...extra].join(',')}'`);
        for (const value of ADVERSARIAL) {
          const [[read] = []] = await rows(session, `SELECT ${portable.literal(value)} AS v`);
          expect(read, `${value} under ${extra.join(',') || 'the default mode'}`).toBe(value);
        }
      }
    } finally {
      await rows(session, `SET SESSION sql_mode = ${dialect.literal(original)}`);
    }
  });

  it('builds the dialect for the session: NO_BACKSLASH_ESCAPES off by default', () => {
    expect(session.server.sqlMode).not.toMatch(/NO_BACKSLASH_ESCAPES/);
    expect(dialect.literal('a\\b')).toBe("'a\\\\b'");
  });

  it('matches contains, startsWith and endsWith case-insensitively under binary collations and BLOBs', async () => {
    const name = 'suite_ci';
    await run([
      `CREATE TABLE ${dialect.qualify(ref(name))} (id INT PRIMARY KEY, bin VARCHAR(50) COLLATE utf8mb4_bin, raw VARBINARY(50), b BLOB)`,
      `INSERT INTO ${dialect.qualify(ref(name))} VALUES (1, 'Hello World', 'Hello World', 'Hello World'), (2, '50%_OFF', '50%_OFF', 'x')`,
    ]);
    const ids = async (filters: FilterGroup) =>
      (
        await rows(
          session,
          await dialect.select({
            ref: ref(name),
            columns: ['id'],
            filters,
            sort: [{ column: 'id', direction: 'asc' }],
            limit: 10,
            offset: 0,
          }),
        )
      ).map((r) => Number(r[0]));
    const one = (
      columnName: string,
      operator: 'contains' | 'startsWith' | 'endsWith',
      value: string,
    ): FilterGroup => ({
      type: 'group',
      id: 'g',
      enabled: true,
      op: 'and',
      items: [{ type: 'condition', id: 'c', enabled: true, column: columnName, operator, value }],
    });
    for (const c of ['bin', 'raw', 'b']) {
      expect(await ids(one(c, 'contains', 'WORLD'))).toEqual([1]);
      expect(await ids(one(c, 'startsWith', 'hello'))).toEqual([1]);
      expect(await ids(one(c, 'endsWith', 'wOrLd'))).toEqual([1]);
    }
    expect(await ids(one('bin', 'contains', '%_o'))).toEqual([2]);
    expect(await ids(one('bin', 'contains', '_'))).toEqual([2]);
  });

  it('runs every row change the dialect writes, with RETURNING * on MariaDB', async () => {
    const name = 'suite_edits';
    await run(
      (
        await dialect.structure(
          {
            kind: 'createTable',
            table: {
              database,
              schema: null,
              name,
              columns: [
                column('id', 'int', { nullable: false }),
                column('name', 'varchar(50)'),
                column('n', 'int', { default: { kind: 'literal', value: 7 } }),
              ],
              primaryKey: ['id'],
              indexes: [],
              foreignKeys: [],
              checks: [],
              uniques: [],
              comment: null,
              options: {},
            },
          },
          null,
        )
      ).statements,
    );
    const structure = await session.introspector.table(ref(name));
    const [insert, update, remove] = await dialect.rowChanges({
      ref: ref(name),
      structure,
      keyColumns: ['id'],
      changes: [
        { op: 'insert', values: { id: 1, name: "o'brien \\", n: { $default: true } } },
        { op: 'update', key: { id: 1 }, set: { name: null } },
        { op: 'delete', key: { id: 1 } },
      ],
      returning: true,
    });
    const inserted = await rows(session, insert ?? '');
    if (server.flavor === 'mariadb') expect(inserted).toEqual([[1, "o'brien \\", 7]]);
    else expect(inserted).toEqual([]);
    await rows(session, update ?? '');
    expect(await rows(session, `SELECT name FROM \`${name}\``)).toEqual([[null]]);
    const deleted = await rows(session, remove ?? '');
    if (server.flavor === 'mariadb') expect(deleted).toEqual([[1, null, 7]]);
    expect(await rows(session, `SELECT COUNT(*) FROM \`${name}\``)).toEqual([[0]]);
  });

  it('applies merged structure changes: FIRST/AFTER, MODIFY, RENAME, checks, keys, comment', async () => {
    const name = 'suite_struct';
    const apply = async (changes: TableChange[]) => {
      const current = await session.introspector.table(ref(name));
      const result = await dialect.structure({ kind: 'alterTable', ref: ref(name), changes }, current);
      expect(result).toMatchObject({
        transactional: false,
        warnings: ['MySQL commits each schema change immediately'],
      });
      await run(result.statements);
      return session.introspector.table(ref(name));
    };
    await run([`CREATE TABLE ${dialect.qualify(ref(name))} (id INT NOT NULL, name VARCHAR(10))`]);
    let s = await apply([
      { kind: 'addColumn', column: column('first', 'int'), after: null },
      {
        kind: 'addColumn',
        column: column('after_id', 'varchar(5)', { default: { kind: 'literal', value: "it's" } }),
        after: 'id',
      },
      {
        kind: 'alterColumn',
        name: 'name',
        column: column('name', 'varchar(100)', { nullable: false, comment: 'the name' }),
      },
      { kind: 'setPrimaryKey', columns: ['id'] },
      { kind: 'addCheck', name: 'id_positive', expression: '`id` > 0' },
      { kind: 'addUnique', name: 'name_unique', columns: ['name'] },
      { kind: 'setComment', comment: 'probe' },
    ]);
    expect(s.columns.map((c) => c.name)).toEqual(['first', 'id', 'after_id', 'name']);
    expect(s.columns.find((c) => c.name === 'after_id')?.default).toBe("'it''s'");
    expect(s.columns.find((c) => c.name === 'name')).toMatchObject({
      dataType: 'varchar(100)',
      nullable: false,
      comment: 'the name',
    });
    expect(s.primaryKey).toEqual(['id']);
    expect(s.checks).toEqual([{ name: 'id_positive', expression: '`id` > 0' }]);
    expect(s.uniques).toEqual([{ name: 'name_unique', columns: ['name'] }]);
    expect(s.comment).toBe('probe');

    s = await apply([
      { kind: 'renameColumn', name: 'after_id', newName: 'renamed' },
      { kind: 'dropCheck', name: 'id_positive' },
      { kind: 'dropUnique', name: 'name_unique' },
      {
        kind: 'addIndex',
        index: { name: 'by_name', columns: [{ name: 'name', order: 'desc' }], unique: false },
      },
      { kind: 'setComment', comment: null },
    ]);
    expect(s.columns.map((c) => c.name)).toEqual(['first', 'id', 'renamed', 'name']);
    expect(s.checks).toEqual([]);
    expect(s.uniques).toEqual([]);
    expect(s.indexes.find((i) => i.name === 'by_name')?.columns[0]?.order).toBe('desc');
    expect(s.comment).toBeNull();

    s = await apply([
      { kind: 'dropColumn', name: 'first' },
      { kind: 'setPrimaryKey', columns: null },
    ]);
    expect(s.columns.map((c) => c.name)).toEqual(['id', 'renamed', 'name']);
    expect(s.primaryKey).toBeNull();

    await run(
      (await dialect.structure({ kind: 'renameObject', ref: ref(name), newName: `${name}_2` }, null))
        .statements,
    );
    await run(
      (
        await dialect.structure(
          { kind: 'truncateTable', ref: ref(`${name}_2`), restartIdentity: true, cascade: false },
          null,
        )
      ).statements,
    );
    await run(
      (await dialect.structure({ kind: 'dropObject', ref: ref(`${name}_2`), cascade: false }, null))
        .statements,
    );
    expect(
      (await session.introspector.objects({ database, schema: null })).map((n) => n.ref.name),
    ).not.toContain(`${name}_2`);
  });

  it('explains a query', async () => {
    expect((await rows(session, dialect.explain('SELECT 1'))).length).toBeGreaterThan(0);
  });
});
