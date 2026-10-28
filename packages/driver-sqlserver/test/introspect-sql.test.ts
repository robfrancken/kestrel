import type { CellValue, ObjectRef } from '@suite/contracts';
import type { IntrospectionStatement, ServerInfo } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { DEFAULT_CONSTRAINT_INFO } from '../src/dialect';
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

describe('SqlserverSession.run', () => {
  it('binds parameters through sp_executesql and keys rows by column name', async () => {
    const port = fakeTds(() => ({
      events: [{ columns: [column('name', 'NVarChar'), column('n', 'Int')] }, { row: ['dbo', 1] }],
    }));
    expect(await session(port).run('SELECT name, n FROM sys.schemas WHERE name = ?', ['dbo'])).toEqual([
      { name: 'dbo', n: 1 },
    ]);
    expect(port.sent).toEqual([
      {
        sql: 'SELECT name, n FROM sys.schemas WHERE name = @__p1',
        params: [{ name: '__p1', type: 'NVarChar', value: 'dbo' }],
      },
    ]);
  });
});
