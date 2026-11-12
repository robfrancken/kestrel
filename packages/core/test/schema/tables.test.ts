import type { ObjectRef } from '@suite/contracts';
import { fakeSql } from '@suite/driver-api';
import { describe, expect, it, vi } from 'vitest';

import { runtimeInternals } from '#core/runtime/internals';
import { readTables } from '#core/runtime/schema/tables';
import { twoFiles } from '../diff/sqlite-files';
import { column, ddl, peopleTable, setupData, tableDef } from './setup';

// readTables (WP 5.8 plan §2.2): many tables of one scope, through Introspector.tables in one slot of the session when
// the driver has it, else table() for each one, every catalog statement a console entry with origin `app`. The schema
// service (schema.tables) and schema diff's loader both read through it.

type Options = Parameters<typeof setupData>[0];

async function scope(options: Options = {}) {
  const setup = await setupData(options);
  await setup.behindTheBack(
    ...ddl({ kind: 'createTable', table: peopleTable() }),
    ...ddl({
      kind: 'createTable',
      table: tableDef('orders', [column('id', 'integer', { nullable: false })], { primaryKey: ['id'] }),
    }),
    ...ddl({ kind: 'createTable', table: tableDef('notes', [column('body')]) }),
    fakeSql.createView({ schema: 'public', name: 'v_people' }, { schema: 'public', name: 'people' }),
  );
  const database = setup.internals.connections.ready('conn-1').defaultDatabase();
  const session = await setup.internals.connections.session('conn-1', 'meta', { database });
  const objects = await setup.internals.schema.objects('conn-1', database, 'public');
  const refs = (...names: string[]): ObjectRef[] =>
    names.map((name) => {
      const found = objects.find((o) => o.ref.name === name);
      if (!found) throw new Error(`no ${name}`);
      return found.ref;
    });
  const sent = () =>
    setup
      .consoleEntries({ origin: 'app' })
      .map((e) => e.sql)
      .join('\n');
  const read = (list: ObjectRef[], signal = new AbortController().signal) =>
    readTables(session, { database, schema: 'public' }, list, signal);
  return { setup, session, database, refs, sent, read };
}

const count = (text: string, call: string) => text.split(`fake_introspect('${call}')`).length - 1;

describe('readTables', () => {
  it('reads every listed table in one tables() call when the driver has it, in the order asked', async () => {
    const { refs, sent, read } = await scope();
    const before = count(sent(), 'tables');
    const tables = await read(refs('people', 'orders', 'notes'));
    expect(tables.map((t) => t.ref.name)).toEqual(['people', 'orders', 'notes']);
    expect(count(sent(), 'tables') - before).toBe(1);
    expect(count(sent(), 'table')).toBe(0);
  });

  it('reads table() for each one without tables(), with the same structures', async () => {
    const bulk = await scope();
    const single = await scope({ fake: { bulkTables: false } });
    const names = ['notes', 'people', 'orders'];
    expect(await single.read(single.refs(...names))).toEqual(await bulk.read(bulk.refs(...names)));
    expect(count(single.sent(), 'table')).toBe(3);
    expect(count(single.sent(), 'tables')).toBe(0);
  });

  it('keeps only the listed tables', async () => {
    const { refs, read } = await scope();
    expect((await read(refs('orders'))).map((t) => t.ref.name)).toEqual(['orders']);
  });

  it('reads with table() whatever the bulk answer doesn’t hold as a table', async () => {
    const { refs, sent, read } = await scope();
    const [view] = await read(refs('v_people'));
    expect(view?.ref).toMatchObject({ name: 'v_people', kind: 'view' });
    expect(count(sent(), 'table')).toBe(1);
  });

  it('falls back to table() for each one when tables() fails', async () => {
    const { session, refs, sent, read } = await scope();
    vi.spyOn(session.driver.introspector, 'tables').mockRejectedValue(new Error('no such table: gone'));
    expect((await read(refs('people', 'orders'))).map((t) => t.ref.name)).toEqual(['people', 'orders']);
    expect(count(sent(), 'table')).toBe(2);
  });

  it('keeps tables of the same name in different schemas apart, for a scope without a schema', async () => {
    const { setup, session, database, sent } = await scope();
    await setup.behindTheBack(
      ...ddl({ kind: 'createSchema', database: null, name: 'a' }),
      ...ddl({ kind: 'createSchema', database: null, name: 'b' }),
      ...ddl({ kind: 'createTable', table: tableDef('users', [column('in_a')], { schema: 'a' }) }),
      ...ddl({ kind: 'createTable', table: tableDef('users', [column('in_b')], { schema: 'b' }) }),
    );
    const users = (schema: string): ObjectRef => ({
      connectionId: '',
      database,
      schema,
      name: 'users',
      kind: 'table',
    });
    const { introspector } = session.driver;
    vi.spyOn(introspector, 'tables').mockImplementation(async () => [
      await introspector.table(users('a')),
      await introspector.table(users('b')),
    ]);
    const tables = await readTables(
      session,
      { database, schema: null },
      [users('a'), users('b')],
      new AbortController().signal,
    );
    expect(tables.map((t) => [t.ref.schema, t.columns.map((c) => c.name)])).toEqual([
      ['a', ['in_a']],
      ['b', ['in_b']],
    ]);
    expect(count(sent(), 'table')).toBe(0);
  });

  it('reads nothing for no tables', async () => {
    const { sent, read } = await scope();
    const before = sent();
    expect(await read([])).toEqual([]);
    expect(sent()).toBe(before);
  });

  it('reports every catalog statement to the console log with origin app, on the meta session', async () => {
    const { setup, refs, read } = await scope({ fake: { bulkTables: false } });
    const before = setup.consoleEntries().length;
    await read(refs('people', 'orders'));
    const entries = setup.consoleEntries().slice(before);
    expect(entries).toHaveLength(2);
    expect(entries.every((e) => e.origin === 'app' && e.sessionKey === 'meta')).toBe(true);
  });

  it('stops with CANCELLED between tables once aborted, and before anything when already aborted', async () => {
    const { refs, sent, read } = await scope({ fake: { bulkTables: false } });
    const controller = new AbortController();
    const reading = read(refs('people', 'orders', 'notes'), controller.signal);
    controller.abort();
    await expect(reading).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(count(sent(), 'table')).toBeLessThan(3);
    const before = sent();
    await expect(read(refs('people'), controller.signal)).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(sent()).toBe(before);
  });
});

describe('schema.tables on SQLite', () => {
  it('reads composite, self-referencing and one-to-one keys with their columns in key order', async () => {
    const { services } = await twoFiles(
      [
        'CREATE TABLE parents (a INTEGER, b TEXT, PRIMARY KEY (a, b))',
        'CREATE TABLE children (id INTEGER PRIMARY KEY, pb TEXT, pa INTEGER, FOREIGN KEY (pa, pb) REFERENCES parents (a, b))',
        'CREATE TABLE tree (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES tree (id))',
        'CREATE TABLE profiles (child_id INTEGER PRIMARY KEY REFERENCES children (id), bio TEXT)',
        'CREATE VIEW v_children AS SELECT * FROM children',
      ],
      [],
    );
    const { items, truncated } = await runtimeInternals(services).schema.tables(
      'src',
      null,
      null,
      new AbortController().signal,
    );
    expect(truncated).toBe(false);
    expect(items.map((t) => t.ref.name)).toEqual(['children', 'parents', 'profiles', 'tree']);
    const keysOf = (name: string) => items.find((t) => t.ref.name === name)?.foreignKeys;
    expect(keysOf('children')).toMatchObject([
      {
        columns: ['pa', 'pb'],
        referencedSchema: null,
        referencedTable: 'parents',
        referencedColumns: ['a', 'b'],
      },
    ]);
    expect(keysOf('tree')).toMatchObject([
      { columns: ['parent_id'], referencedTable: 'tree', referencedColumns: ['id'] },
    ]);
    expect(keysOf('profiles')).toMatchObject([{ columns: ['child_id'], referencedTable: 'children' }]);
    expect(items.every((t) => t.ref.connectionId === 'src')).toBe(true);
  });
});
