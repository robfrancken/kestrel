import { expect } from 'vitest';

import { contract, nextEvent } from './_harness';
import { openFixture, withItems } from './_harness/live';

// schema.* (spec 02 §5.8). Owner: WP 1.6; schema.tables: WP 5.8. Cases run on a SQLite connection with a table each
// case creates, except mock-only ones that need the mock's Postgres fixture.

contract('schema', ({ test }) => {
  test('answers NOT_FOUND for a connection that is not open', async ({ core }) => {
    const connectionId = 'no-such-connection';
    await expect(core.schema.databases({ connectionId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(core.schema.search({ connectionId, query: 'x', limit: 5 })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(core.schema.refresh({ connectionId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  test('lists databases, schemas and objects', async ({ core, target }) => {
    const { connectionId, ref } = await withItems(core, target, 0);
    expect(await core.schema.databases({ connectionId })).toContain('main');
    expect(await core.schema.schemas({ connectionId, database: null })).toEqual([]);
    const objects = await core.schema.objects({
      connectionId,
      database: null,
      schema: null,
      kinds: ['table'],
    });
    const node = objects.find((o) => o.ref.name === ref.name);
    expect(node?.ref).toMatchObject({ connectionId, kind: 'table', name: ref.name });
    expect(objects.every((o) => o.ref.kind === 'table')).toBe(true);
  });

  test('describes a table, its DDL, completion data and types', async ({ core, target }) => {
    const { connectionId, ref } = await withItems(core, target, 0);
    const structure = await core.schema.table({ ref });
    expect(structure).toMatchObject({ ref: { connectionId, name: ref.name }, primaryKey: ['id'] });
    expect(structure.columns.map((c) => c.name)).toEqual(['id', 'label']);
    expect((await core.schema.ddl({ ref })).sql).toMatch(/CREATE TABLE/i);
    const completion = await core.schema.completion({ connectionId, database: null, schema: null });
    expect(completion.tables.map((t) => t.name)).toContain(ref.name);
    const types = await core.schema.types({ connectionId, database: null });
    expect(types.length).toBeGreaterThan(0);
  });

  test('rejects schema.table for objects that are not tables or views', async ({ core, target }) => {
    const { ref } = await withItems(core, target, 0);
    await expect(core.schema.table({ ref: { ...ref, kind: 'function' } })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  test('searches object names fuzzily with highlights', async ({ core, target }) => {
    const { connectionId, ref } = await withItems(core, target, 0);
    const { items } = await core.schema.search({ connectionId, query: 'contract_it', limit: 5 });
    expect(items[0]).toMatchObject({ ref: { connectionId, name: ref.name } });
    expect(items[0]?.highlights.slice(0, 3)).toEqual([0, 1, 2]);
    expect(items.length).toBeLessThanOrEqual(5);
  });

  test('refresh emits schema.invalidated to every window', async ({ core, target, openWindow }) => {
    const { connectionId } = await withItems(core, target, 0);
    const other = openWindow('other');
    const seen = nextEvent(other, 'schema.invalidated');
    await core.schema.refresh({ connectionId });
    expect(await seen).toEqual({ connectionId, database: null, schema: null, ref: null });
  });

  test('schema.tables returns every table of the scope, in schema.objects order, as schema.table describes each', async ({
    core,
    target,
  }) => {
    const { connectionId, ref } = await withItems(core, target, 0);
    const scope = { connectionId, database: null, schema: null };
    const objects = await core.schema.objects({ ...scope, kinds: ['table'] });
    const { items, truncated } = await core.schema.tables(scope);
    expect(truncated).toBe(false);
    expect(items.map((t) => t.ref)).toEqual(objects.map((o) => o.ref));
    expect(items.map((t) => t.ref.name)).toContain(ref.name);
    for (const item of items) expect(item, item.ref.name).toEqual(await core.schema.table({ ref: item.ref }));
  });

  test(
    'schema.tables leaves out views and materialized views',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      const scope = { connectionId, database: null, schema: 'public' };
      const objects = await core.schema.objects(scope);
      expect(objects.some((o) => o.ref.kind === 'view' || o.ref.kind === 'materializedView')).toBe(true);
      const { items } = await core.schema.tables(scope);
      expect(items.map((t) => t.ref.name)).toEqual(
        objects.filter((o) => o.ref.kind === 'table').map((o) => o.ref.name),
      );
    },
    // The mock's Postgres fixture has the views; the core's side is in packages/core/test/schema/service.test.ts.
    { mockOnly: '5.8' },
  );
});
