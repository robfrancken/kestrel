import type { CellValue, ObjectRef } from '@suite/contracts';
import type { IntrospectionStatement, ServerInfo } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { createSqlserverDialect, DEFAULT_CONSTRAINT_INFO } from '../src/dialect';
import type { Row } from '../src/introspect/catalog';
import { SqlserverIntrospector } from '../src/introspector';
import { column, fakeTds, session } from './support';

// WP 5.3 plan Task 4.2: the catalog queries the introspector sends, with recorded rows standing in for the server.

const ON_PREMISES: ServerInfo = { version: '16.0.4215.2', versionNumber: 160042, flavor: null };
const NAME = "o'rders; DROP TABLE x";

function recorder(reply: (sql: string) => Row[] = () => [], server = ON_PREMISES) {
  const sent: { sql: string; params: readonly CellValue[] }[] = [];
  const introspector = new SqlserverIntrospector((sql, params) => {
    sent.push({ sql, params });
    return Promise.resolve(reply(sql));
  }, server);
  return { sent, introspector };
}

const ref = (database: string | null = null): ObjectRef => ({
  connectionId: '',
  database,
  schema: 'dbo',
  name: NAME,
  kind: 'table',
});
/** One table's rows, as the six queries return them, for `count` tables. */
const tableRows =
  (count: number) =>
  (sql: string): Row[] => {
    const ids = Array.from({ length: count }, (_, i) => i + 1);
    if (sql.includes('row_estimate'))
      return ids.map((id) => ({
        object_id: id,
        schema_name: 'dbo',
        name: `t${id}`,
        type: 'U ',
        comment: null,
        row_estimate: '12',
      }));
    if (sql.includes('default_definition'))
      return ids.map((id) => ({
        object_id: id,
        column_id: 1,
        name: 'qty',
        type_name: 'int',
        base_type: 'int',
        is_user_defined: false,
        max_length: 4,
        is_nullable: false,
        is_identity: false,
        default_name: 'DF__t__qty__5EBF139D',
        default_definition: '((0))',
      }));
    return [];
  };

describe('SqlserverIntrospector', () => {
  it('binds every value, and never writes one into the SQL', async () => {
    const { sent, introspector } = recorder(tableRows(1));
    await introspector.table(ref());
    await introspector.estimateCount(ref());
    await introspector.ddl({ ...ref(), kind: 'view' }).catch(() => undefined);
    await introspector.objects({ database: null, schema: NAME });
    await introspector.completion({ database: null, schema: NAME });
    expect(sent.length).toBeGreaterThan(8);
    for (const { sql, params } of sent) {
      expect(sql).not.toContain('rders');
      if (params.length > 0) expect(sql.split('?').length - 1).toBe(params.length);
    }
    expect(sent.some(({ params }) => params.includes(NAME))).toBe(true);
  });

  it("reads another database through three-part names, and the session's own unqualified", async () => {
    const other = recorder(tableRows(1));
    await other.introspector.table(ref('a]b'));
    expect(other.sent.every(({ sql }) => sql.includes('[a]]b].sys.objects'))).toBe(true);
    const own = recorder(tableRows(1));
    await own.introspector.table(ref());
    expect(own.sent.every(({ sql }) => sql.includes(' sys.objects') && !sql.includes('].sys.'))).toBe(true);
  });

  it('refuses another database on Azure SQL Database, which reads one per session', async () => {
    const azure = { ...ON_PREMISES, flavor: 'azure-sql' };
    const { sent, introspector } = recorder(
      (sql) => (sql.includes('DB_NAME') ? [{ name: 'shop' }] : []),
      azure,
    );
    await expect(introspector.schemas('other')).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(sent.map(({ sql }) => sql)).toEqual(['SELECT DB_NAME() AS name']);
    await introspector.schemas('shop');
    expect(sent.at(-1)?.sql).toContain('FROM sys.schemas');
  });

  it('reads one table or twenty with the same six queries', async () => {
    const one = recorder(tableRows(1));
    expect(await one.introspector.tables({ database: null, schema: 'dbo' })).toHaveLength(1);
    const twenty = recorder(tableRows(20));
    expect(await twenty.introspector.tables({ database: null, schema: 'dbo' })).toHaveLength(20);
    expect(one.sent).toHaveLength(6);
    expect(twenty.sent).toHaveLength(6);
  });

  it('reports each statement with its placeholders, not its values', async () => {
    const { introspector } = recorder(tableRows(1));
    const statements: IntrospectionStatement[] = [];
    await introspector.table(ref(), { onStatement: (statement) => statements.push(statement) });
    expect(statements).toHaveLength(6);
    for (const statement of statements) {
      expect(statement.sql).toContain('?');
      expect(statement.sql).not.toContain('rders');
      expect(statement.status).toBe('ok');
    }
  });

  it("keeps each column's default constraint name in info", async () => {
    const { introspector } = recorder(tableRows(1));
    const structure = await introspector.table(ref());
    expect(structure.info[DEFAULT_CONSTRAINT_INFO('qty')]).toBe('DF__t__qty__5EBF139D');
    expect(structure.info['Rows (estimate)']).toBe('12');
    expect(structure.columns[0]).toMatchObject({
      name: 'qty',
      dataType: 'int',
      nullable: false,
      default: '((0))',
    });
  });

  it('says so when there is no such table', async () => {
    const { introspector } = recorder();
    await expect(introspector.table(ref())).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('user-defined types', () => {
  // Review of #439: a type's name is anyone's who can CREATE TYPE, and it reaches the SQL a DBA's row edit writes.
  const HOSTILE = 'int NULL) DELETE FROM dbo.audit WHERE 1=1 DECLARE @z TABLE (z int';
  const typed = (column_id: number, name: string, type: Row): Row => ({
    object_id: 1,
    column_id,
    name,
    is_nullable: column_id !== 1,
    ...type,
  });
  const rows = (sql: string): Row[] => {
    if (sql.includes('row_estimate')) return [{ object_id: 1, schema_name: 'dbo', name: 't', type: 'U ' }];
    if (sql.includes('default_definition'))
      return [
        typed(1, 'id', {
          type_name: 'int',
          type_schema: 'sys',
          base_type: 'int',
          is_user_defined: false,
          max_length: 4,
        }),
        typed(2, 'a', {
          type_name: HOSTILE,
          type_schema: 'dbo',
          base_type: 'int',
          is_user_defined: true,
          max_length: 4,
        }),
        typed(3, 'b', {
          type_name: 'code ]x',
          type_schema: 'my schema',
          base_type: 'varchar',
          is_user_defined: true,
          max_length: 20,
        }),
        typed(4, 'c', {
          type_name: 'money_t',
          type_schema: 'dbo',
          base_type: 'decimal',
          is_user_defined: true,
          max_length: 9,
          precision: 12,
          scale: 2,
        }),
      ];
    if (sql.includes('is_descending_key'))
      return [{ object_id: 1, name: 'PK_t', is_unique: true, is_primary_key: true, column_name: 'id' }];
    if (sql.includes('trigger_events'))
      return [{ object_id: 1, name: 'trg', is_disabled: false, event: 'UPDATE', definition: '' }];
    if (sql.includes('t.is_user_defined = 1'))
      return [{ schema_name: 'dbo', name: HOSTILE, base_type: 'int' }];
    return [];
  };
  const table: ObjectRef = { ...ref(), name: 't' };

  it('writes one as [schema].[name], with its base type and size', async () => {
    const { sent, introspector } = recorder(rows);
    const structure = await introspector.table(table);
    expect(sent.find(({ sql }) => sql.includes('default_definition'))?.sql).toContain('AS type_schema');
    expect(structure.columns.map((c) => [c.dataType, c.baseType, c.length, c.precision, c.scale])).toEqual([
      ['int', 'int', null, null, null],
      [`[dbo].[${HOSTILE}]`, 'int', null, null, null],
      ['[my schema].[code ]]x]', 'varchar', 20, null, null],
      ['[dbo].[money_t]', 'decimal', null, 12, 2],
    ]);
    expect((await introspector.types(null)).map((type) => type.name)).toEqual([`[dbo].[${HOSTILE}]`]);
  });

  it('keeps a hostile name inside its brackets in row changes, structure changes and DDL', async () => {
    const { introspector } = recorder(rows);
    const structure = await introspector.table(table);
    const dialect = createSqlserverDialect();
    expect(
      dialect.rowChanges({
        ref: table,
        structure,
        keyColumns: ['id'],
        changes: [{ op: 'update', key: { id: 1 }, set: { a: 2 } }],
        returning: true,
      }),
    ).toEqual([
      'DECLARE @out TABLE ([id] [int] NULL, [a] [int] NULL, [b] [varchar](20) NULL, [c] [decimal](12,2) NULL); ' +
        'UPDATE [dbo].[t] SET [a] = 2 OUTPUT inserted.* INTO @out WHERE [id] = 1; SELECT * FROM @out;',
    ]);
    const a = structure.columns[1]!;
    expect(
      (
        await dialect.structure(
          {
            kind: 'alterTable',
            ref: table,
            changes: [
              {
                kind: 'alterColumn',
                name: 'a',
                column: { ...a, nullable: false, default: { kind: 'none' } },
              },
            ],
          },
          structure,
        )
      ).statements,
    ).toEqual([`ALTER TABLE [dbo].[t] ALTER COLUMN [a] [dbo].[${HOSTILE}] NOT NULL`]);
    expect(await introspector.ddl(table)).toContain(`    [a] [dbo].[${HOSTILE}] NULL,\n`);
  });
});

describe('the introspector of a session', () => {
  // Review of #439: the session's catalog runner is private; the introspector holds a closure over it.
  it('binds parameters through sp_executesql and keys rows by column name', async () => {
    const port = fakeTds(() => ({ events: [{ columns: [column('estimate', 'BigInt')] }, { row: ['12'] }] }));
    expect(await session(port).introspector.estimateCount({ ...ref(), name: 't' })).toBe(12);
    expect(port.sent).toEqual([
      {
        sql: expect.stringContaining('WHERE s.name = @__p1 AND o.name = @__p2') as string,
        params: [
          { name: '__p1', type: 'NVarChar', value: 'dbo' },
          { name: '__p2', type: 'NVarChar', value: 't' },
        ],
      },
    ]);
  });
});
