import type { ObjectRef } from '@suite/contracts';
import type { IntrospectionStatement } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { catalogFake, extraTables } from './support/catalog';
import { connected } from './sessions';

// Plan §2.14: every catalog query is a stateless read with `{name:String}` parameters, never a user value in its text,
// and each one reaches onStatement with its placeholders.

const ref = (name: string, kind: ObjectRef['kind'] = 'table'): ObjectRef => ({
  connectionId: '',
  database: 'shop',
  schema: null,
  name,
  kind,
});

describe('ClickhouseIntrospector’s queries', () => {
  it('passes the database and table as parameters, never in the text, and reads at readonly = 2', async () => {
    const fake = catalogFake();
    const session = await connected(fake);
    const { introspector } = session;
    await introspector.objects({ database: 'shop', schema: null });
    await introspector.table(ref('orders'));
    await introspector.tables?.({ database: 'shop', schema: null });
    await introspector.completion({ database: 'shop', schema: null });
    await introspector.estimateCount(ref('orders'));
    expect(fake.calls.length).toBeGreaterThan(5);
    for (const call of fake.calls) {
      expect(call.sql).not.toContain('shop');
      expect(call.settings.readonly).toBe('2');
      // User-defined functions belong to the server, not to a database.
      if (call.sql.includes('system.functions')) continue;
      expect(call.sql).not.toContain("'orders'");
      expect(call.settings.param_db).toBe('shop');
    }
    expect(fake.calls.find((c) => c.sql.includes('system.columns WHERE'))?.settings.param_name).toBe(
      'orders',
    );
  });

  it('leaves temporary tables out and lists the databases without information_schema', async () => {
    const fake = catalogFake();
    const session = await connected(fake);
    expect(await session.introspector.databases()).toEqual(['default', 'shop', 'system']);
    expect(fake.calls[0]?.sql).toContain("NOT IN ('INFORMATION_SCHEMA', 'information_schema')");
    await session.introspector.objects({ database: 'shop', schema: null });
    expect(fake.calls[1]?.sql).toContain('NOT is_temporary');
    expect(await session.introspector.schemas('shop')).toEqual([]);
    expect(await session.introspector.types('shop')).toEqual([]);
  });

  it('reports each statement to onStatement, with its placeholders', async () => {
    const fake = catalogFake();
    const session = await connected(fake);
    const statements: IntrospectionStatement[] = [];
    await session.introspector.table(ref('orders'), { onStatement: (s) => statements.push(s) });
    expect(statements).toHaveLength(3);
    for (const s of statements) {
      expect(s.sql).toContain('{db:String}');
      expect(s.sql).toContain('{name:String}');
      expect(s).toMatchObject({ status: 'ok', error: null });
    }
    expect(statements.map((s) => s.rowCount)).toEqual([1, 10, 2]);
  });

  it('sends as many statements for twenty more tables as for one (bulkTables)', async () => {
    const count = async (extra: number) => {
      const session = await connected(catalogFake(extraTables(extra)));
      let statements = 0;
      const tables = await session.introspector.tables?.(
        { database: 'shop', schema: null },
        { onStatement: () => statements++ },
      );
      return { statements, tables: tables?.length };
    };
    expect(await count(0)).toEqual({ statements: 3, tables: 4 });
    expect(await count(20)).toEqual({ statements: 3, tables: 24 });
  });

  it('maps engines to kinds, and lists user-defined functions', async () => {
    const session = await connected(catalogFake());
    const nodes = await session.introspector.objects({ database: 'shop', schema: null });
    expect(nodes.map((n) => `${n.ref.kind}:${n.ref.name}`)).toEqual([
      'table:orders',
      'table:nokey',
      'view:v',
      'materializedView:mv',
      'function:f',
    ]);
    expect(nodes[0]).toMatchObject({ comment: 'Orders', rowEstimate: 1234, sizeBytes: 2048 });
    const tablesOnly = await session.introspector.objects({ database: 'shop', schema: null }, [
      'table',
      'view',
      'materializedView',
    ]);
    expect(tablesOnly.map((n) => n.ref.name)).toEqual(['orders', 'nokey', 'v', 'mv']);
  });

  it('returns SHOW CREATE’s statement as the server masks it, run in the current database', async () => {
    const fake = catalogFake();
    const session = await connected(fake);
    const ddl = await session.introspector.ddl(ref('orders'));
    expect(fake.calls[0]?.sql).toBe('SHOW CREATE TABLE `shop`.`orders`');
    expect(fake.calls[0]?.settings).not.toHaveProperty('format_display_secrets_in_show_and_select');
    expect(ddl).toBe(
      "CREATE TABLE orders\n(\n    `id` Int32\n)\nENGINE = S3('https://bucket/x', 'key', '[HIDDEN]')\nORDER BY id",
    );
    expect(await session.introspector.ddl({ ...ref('shop', 'database'), database: null })).toBe(
      'CREATE DATABASE shop\nENGINE = Atomic',
    );
    expect(fake.calls.at(-1)?.sql).toBe('SHOW CREATE DATABASE `shop`');
    expect(await session.introspector.ddl({ ...ref('f', 'function'), database: null })).toBe(
      'CREATE FUNCTION f AS (x) -> x + 1',
    );
    expect(fake.calls.at(-1)?.settings.param_name).toBe('f');
  });

  it('reads the row estimate from total_rows, and completion from one columns query', async () => {
    const fake = catalogFake();
    const session = await connected(fake);
    expect(await session.introspector.estimateCount(ref('orders'))).toBe(1234);
    const completion = await session.introspector.completion({ database: 'shop', schema: null });
    expect(fake.calls).toHaveLength(2);
    expect(completion).toMatchObject({ defaultSchema: null, schemas: [], truncated: false });
    expect(completion.tables.map((t) => `${t.kind}:${t.name}`)).toEqual(
      ['table:mv', 'table:nokey', 'table:orders', 'view:v'].map((s) =>
        s.replace('table:mv', 'materializedView:mv'),
      ),
    );
    expect(completion.tables.find((t) => t.name === 'orders')?.columns?.[0]).toEqual({
      name: 'id',
      dataType: 'Int32',
    });
    // Review of #517, item 5: the server stops one row past the cap, which is how `truncated` is known.
    expect(fake.calls[1]?.sql).toMatch(/ LIMIT 100001$/);
  });

  it('uses the session’s database when a ref names none', async () => {
    const fake = catalogFake();
    const session = await connected(fake, { database: 'shop' });
    await session.introspector.objects({ database: null, schema: null });
    expect(fake.calls[0]?.settings.param_db).toBe('shop');
  });
});
