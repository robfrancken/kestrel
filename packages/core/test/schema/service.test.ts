import type { ObjectRef } from '@suite/contracts';
import { fakeSql } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { windowA } from '../runtime/fakes';
import { ddl, peopleTable, setupData, tableDef, column } from './setup';

// The schema service (spec 01 §4.4, 02 §5.8): cached introspection per connection through the `meta` session.

const people: ObjectRef = {
  connectionId: 'conn-1',
  database: 'postgres',
  schema: 'public',
  name: 'people',
  kind: 'table',
};

async function seeded() {
  const setup = await setupData();
  await setup.behindTheBack(
    ...ddl({ kind: 'createTable', table: peopleTable() }),
    ...ddl({ kind: 'createSchema', database: null, name: 'audit' }),
    ...ddl({ kind: 'createTable', table: tableDef('log', [column('line')], { schema: 'audit' }) }),
  );
  return setup;
}

const metaEntries = (setup: Awaited<ReturnType<typeof seeded>>) =>
  setup.consoleEntries({ sessionKey: 'meta', origin: 'app' });

describe('schema service: introspection', () => {
  it('never lists {brand}’s own databases: a snapshot’s, a restore’s or a masked clone’s copy', async () => {
    const setup = await seeded();
    await setup.behindTheBack(
      ...[
        'shop',
        'shop__snap_1a2b3c4d5e6f',
        'shop__restore_1a2b3c4d5e6f',
        'shop__masking_1a2b3c4d5e6f',
      ].flatMap((name) => ddl({ kind: 'createDatabase', name, options: {} })),
    );
    expect(await setup.internals.schema.databases('conn-1')).toEqual(['postgres', 'shop']);
  });

  it('returns databases, schemas and objects through the meta session, recording each as console.entry', async () => {
    const setup = await seeded();
    const { schema } = setup.internals;
    const before = metaEntries(setup).length;
    await expect(schema.databases('conn-1')).resolves.toEqual(['postgres']);
    await expect(schema.schemas('conn-1', null)).resolves.toEqual([
      { name: 'audit', isSystem: false },
      { name: 'public', isSystem: false },
    ]);
    const objects = await schema.objects('conn-1', null, 'public');
    expect(objects.map((o) => o.ref)).toEqual([{ ...people, database: null }]);
    expect(metaEntries(setup).length - before).toBe(3);
  });

  it('fills in the connection id on every ref it returns', async () => {
    const setup = await seeded();
    const { schema } = setup.internals;
    const [node] = await schema.objects('conn-1', 'postgres', 'audit');
    expect(node?.ref.connectionId).toBe('conn-1');
    const structure = await schema.table(people);
    expect(structure.ref).toEqual(people);
  });

  it('filters objects by kind', async () => {
    const setup = await seeded();
    const { schema } = setup.internals;
    await setup.behindTheBack(
      fakeSql.createView({ schema: 'public', name: 'v_people' }, { schema: 'public', name: 'people' }),
    );
    await expect(
      schema.objects('conn-1', 'postgres', 'public', ['view']).then((o) => o.map((n) => n.ref.name)),
    ).resolves.toEqual(['v_people']);
    await expect(
      schema.objects('conn-1', 'postgres', 'public').then((o) => o.map((n) => n.ref.name)),
    ).resolves.toEqual(['people', 'v_people']);
  });

  it('returns table structure, DDL, completion data and types (built-in plus user-defined)', async () => {
    const setup = await seeded();
    const { schema } = setup.internals;
    const structure = await schema.table(people);
    expect(structure.columns.map((c) => c.name)).toEqual(['id', 'name', 'email']);
    expect(structure.primaryKey).toEqual(['id']);
    await expect(schema.ddl(people)).resolves.toMatch(/^CREATE TABLE "public"."people"/);
    const completion = await schema.completion('conn-1', null, 'public');
    expect(completion.tables.map((t) => t.name)).toEqual(['people']);
    const types = await schema.types('conn-1', null);
    expect(types.map((t) => t.name)).toContain('integer');
  });

  it('rejects schema.table for objects that are not tables or views', async () => {
    const setup = await seeded();
    await expect(setup.internals.schema.table({ ...people, kind: 'function' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('rejects NOT_FOUND when the connection is not open', async () => {
    const setup = await seeded();
    await setup.runtime.connections.close('conn-1', windowA);
    await expect(setup.internals.schema.databases('conn-1')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('schema service: caches', () => {
  it('serves repeated calls from the cache, per connection and scope', async () => {
    const setup = await seeded();
    const { schema } = setup.internals;
    await schema.objects('conn-1', 'postgres', 'public');
    await schema.table(people);
    await schema.schemas('conn-1', 'postgres');
    const before = metaEntries(setup).length;
    await schema.objects('conn-1', 'postgres', 'public');
    await schema.objects('conn-1', 'postgres', 'public', ['table']);
    await schema.table(people);
    await schema.schemas('conn-1', 'postgres');
    expect(metaEntries(setup).length).toBe(before);
    // Another scope is another entry.
    await schema.objects('conn-1', 'postgres', 'audit');
    expect(metaEntries(setup).length).toBe(before + 1);
  });

  it('a null database means the default one and shares its entries', async () => {
    const setup = await seeded();
    const { schema } = setup.internals;
    await schema.schemas('conn-1', null);
    const before = metaEntries(setup).length;
    await schema.schemas('conn-1', 'postgres');
    expect(metaEntries(setup).length).toBe(before);
  });

  it('refresh of the whole connection drops every entry and emits schema.invalidated', async () => {
    const setup = await seeded();
    const { schema } = setup.internals;
    await schema.objects('conn-1', 'postgres', 'public');
    await setup.behindTheBack(...ddl({ kind: 'createTable', table: tableDef('later', [column('a')]) }));
    await expect(
      schema.objects('conn-1', 'postgres', 'public').then((o) => o.map((n) => n.ref.name)),
    ).resolves.toEqual(['people']);
    schema.refresh('conn-1', {});
    expect(setup.invalidations()).toContainEqual({
      connectionId: 'conn-1',
      database: null,
      schema: null,
      ref: null,
    });
    await expect(
      schema.objects('conn-1', 'postgres', 'public').then((o) => o.map((n) => n.ref.name)),
    ).resolves.toEqual(['later', 'people']);
  });

  it('refresh of one schema drops that schema only', async () => {
    const setup = await seeded();
    const { schema } = setup.internals;
    await schema.objects('conn-1', 'postgres', 'public');
    await schema.objects('conn-1', 'postgres', 'audit');
    await schema.databases('conn-1');
    const before = metaEntries(setup).length;
    schema.refresh('conn-1', { database: 'postgres', schema: 'audit' });
    expect(setup.invalidations().at(-1)).toEqual({
      connectionId: 'conn-1',
      database: 'postgres',
      schema: 'audit',
      ref: null,
    });
    await schema.objects('conn-1', 'postgres', 'public');
    await schema.databases('conn-1');
    expect(metaEntries(setup).length).toBe(before);
    await schema.objects('conn-1', 'postgres', 'audit');
    expect(metaEntries(setup).length).toBe(before + 1);
  });

  it('refresh of one database drops its entries but keeps the database list', async () => {
    const setup = await seeded();
    const { schema } = setup.internals;
    await schema.objects('conn-1', 'postgres', 'public');
    await schema.databases('conn-1');
    const before = metaEntries(setup).length;
    schema.refresh('conn-1', { database: 'postgres' });
    await schema.databases('conn-1');
    expect(metaEntries(setup).length).toBe(before);
    await schema.objects('conn-1', 'postgres', 'public');
    expect(metaEntries(setup).length).toBe(before + 1);
  });

  it('refresh rejects NOT_FOUND for a connection that is not open', async () => {
    const setup = await seeded();
    await setup.runtime.connections.close('conn-1', windowA);
    expect(() => setup.internals.schema.refresh('conn-1', {})).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
  });

  it('RuntimeInternals.invalidate drops everything for the connection, table structures included', async () => {
    const setup = await seeded();
    const { schema } = setup.internals;
    await schema.objects('conn-1', 'postgres', 'public');
    await schema.table(people);
    await setup.behindTheBack(
      ...ddl({ kind: 'alterTable', ref: people, changes: [{ kind: 'dropColumn', name: 'email' }] }),
    );
    setup.internals.invalidate('conn-1');
    const structure = await schema.table(people);
    expect(structure.columns.map((c) => c.name)).toEqual(['id', 'name']);
    await expect(setup.runtime.connections.structure(people)).resolves.toMatchObject({
      columns: [{ name: 'id' }, { name: 'name' }],
    });
  });

  it('DDL run by the query runner drops the caches', async () => {
    const setup = await seeded();
    const { schema } = setup.internals;
    await schema.objects('conn-1', 'postgres', 'public');
    const [create = ''] = ddl({ kind: 'createTable', table: tableDef('from_editor', [column('a')]) });
    await setup.runToEnd(create);
    await expect(
      schema.objects('conn-1', 'postgres', 'public').then((o) => o.map((n) => n.ref.name)),
    ).resolves.toEqual(['from_editor', 'people']);
  });

  it('closing the connection drops its caches', async () => {
    const setup = await seeded();
    const { schema } = setup.internals;
    await schema.objects('conn-1', 'postgres', 'public');
    await setup.runtime.connections.close('conn-1', windowA);
    await setup.runtime.connections.open('conn-1', windowA);
    const before = metaEntries(setup).length;
    await schema.objects('conn-1', 'postgres', 'public');
    expect(metaEntries(setup).length).toBe(before + 1);
  });

  it('a failed load is not cached', async () => {
    const setup = await seeded();
    const { schema } = setup.internals;
    const missing = { ...people, name: 'missing' };
    await expect(schema.table(missing)).rejects.toMatchObject({ code: 'QUERY_ERROR' });
    await setup.behindTheBack(...ddl({ kind: 'createTable', table: tableDef('missing', [column('a')]) }));
    await expect(schema.table(missing)).resolves.toMatchObject({ ref: missing });
  });

  it('a fresh table read bypasses the cache and replaces the entry', async () => {
    const setup = await seeded();
    const { schema } = setup.internals;
    await schema.table(people);
    await setup.behindTheBack(
      ...ddl({ kind: 'alterTable', ref: people, changes: [{ kind: 'dropColumn', name: 'email' }] }),
    );
    expect((await schema.table(people)).columns).toHaveLength(3);
    expect((await schema.table(people, { fresh: true })).columns).toHaveLength(2);
    expect((await schema.table(people)).columns).toHaveLength(2);
  });
});

describe('schema service: schema.tables (WP 5.8)', () => {
  const people = (connectionId = 'conn-1'): ObjectRef => ({
    connectionId,
    database: 'postgres',
    schema: 'public',
    name: 'people',
    kind: 'table',
  });

  async function three(options: Parameters<typeof setupData>[0] = {}) {
    const setup = await setupData(options);
    await setup.behindTheBack(
      ...ddl({ kind: 'createTable', table: peopleTable() }),
      ...ddl({ kind: 'createTable', table: tableDef('orders', [column('id', 'integer')]) }),
      ...ddl({ kind: 'createTable', table: tableDef('notes', [column('body')]) }),
      ...ddl({ kind: 'createSchema', database: null, name: 'audit' }),
      ...ddl({ kind: 'createTable', table: tableDef('log', [column('line')], { schema: 'audit' }) }),
      fakeSql.createView({ schema: 'public', name: 'v_people' }, { schema: 'public', name: 'people' }),
    );
    const tables = (signal = new AbortController().signal) =>
      setup.internals.schema.tables('conn-1', null, 'public', signal);
    const tableCalls = () =>
      setup
        .consoleEntries({ origin: 'app' })
        .map((e) => e.sql)
        .join('\n')
        .split(`fake_introspect('table')`).length - 1;
    return { setup, tables, tableCalls };
  }

  it("returns the scope's tables in schema.objects order, as schema.table describes each, and no views", async () => {
    const { setup, tables } = await three();
    const { items, truncated } = await tables();
    expect(truncated).toBe(false);
    const objects = await setup.internals.schema.objects('conn-1', null, 'public', ['table']);
    expect(items.map((t) => t.ref.name)).toEqual(objects.map((o) => o.ref.name));
    expect(items.map((t) => t.ref.name)).not.toContain('v_people');
    for (const item of items) expect(item).toEqual(await setup.internals.schema.table(item.ref));
    expect(items.every((t) => t.ref.connectionId === 'conn-1')).toBe(true);
  });

  it('fills the per-table cache, so schema.table and a second schema.tables read nothing', async () => {
    const { setup, tables } = await three();
    await tables();
    const before = metaEntries(setup).length;
    await setup.internals.schema.table(people());
    await tables();
    expect(metaEntries(setup).length).toBe(before);
  });

  it('reads only the tables not in the cache yet', async () => {
    const { setup, tables, tableCalls } = await three({ fake: { bulkTables: false } });
    await setup.internals.schema.table(people());
    const before = tableCalls();
    await tables();
    expect(tableCalls() - before).toBe(2);
  });

  it('returns a table read fresh after a change, without a refresh', async () => {
    const { setup, tables } = await three();
    await tables();
    await setup.behindTheBack(
      ...ddl({ kind: 'alterTable', ref: people(), changes: [{ kind: 'dropColumn', name: 'email' }] }),
    );
    await setup.internals.schema.table(people(), { fresh: true });
    const { items } = await tables();
    expect(items.find((t) => t.ref.name === 'people')?.columns.map((c) => c.name)).toEqual(['id', 'name']);
  });

  it('reads again after a refresh', async () => {
    const { setup, tables } = await three();
    await tables();
    setup.internals.schema.refresh('conn-1', { schema: 'public' });
    const before = metaEntries(setup).length;
    await tables();
    expect(metaEntries(setup).length).toBeGreaterThan(before);
  });

  it('rejects CANCELLED once aborted, and keeps nothing it hadn’t read, so the next call reads it', async () => {
    const { tables, tableCalls } = await three({ fake: { bulkTables: false } });
    const controller = new AbortController();
    const reading = tables(controller.signal);
    controller.abort();
    await expect(reading).rejects.toMatchObject({ code: 'CANCELLED' });
    const before = tableCalls();
    expect((await tables()).items).toHaveLength(3);
    expect(tableCalls()).toBeGreaterThan(before);
  });

  it('rejects NOT_FOUND when the connection is not open', async () => {
    const { setup } = await three();
    await expect(
      setup.internals.schema.tables('nope', null, null, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
