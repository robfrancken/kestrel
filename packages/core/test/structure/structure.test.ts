import type { ObjectRef, StructureOperation, TableStructure } from '@suite/contracts';
import { createFakeDialect, type FakeDriver } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { windowA } from '../runtime/fakes';
import { column, peopleTable, setupData, ddl } from '../schema/setup';

// structure.* (spec 01 §4.4, 02 §5.14): preview from the current structure, apply transactionally or step by step.

const people: ObjectRef = {
  connectionId: 'conn-1',
  database: null,
  schema: 'public',
  name: 'people',
  kind: 'table',
};
const dialect = createFakeDialect();

const addTwo: StructureOperation = {
  kind: 'alterTable',
  ref: people,
  changes: [
    { kind: 'addColumn', column: column('phone') },
    { kind: 'addColumn', column: column('city') },
  ],
};

type Descriptor = (fake: FakeDriver) => FakeDriver['descriptor'];

/** FakeDriver without transactional DDL (MySQL). */
const nonTransactional: Descriptor = (fake) => ({
  ...fake.descriptor,
  capabilitiesFor: (server) => ({ ...fake.descriptor.capabilitiesFor(server), transactionalDdl: false }),
});

/** A dialect whose ALTER statements depend on the current structure, as real ones do. */
const structureAware: Descriptor = (fake) => ({
  ...fake.descriptor,
  createDialect: (server) => {
    const base = fake.descriptor.createDialect(server);
    return {
      ...base,
      structure: async (op: StructureOperation, current: TableStructure | null) => {
        const built = await base.structure(op, current);
        return current
          ? {
              ...built,
              statements: built.statements.map((s) => `-- ${current.columns.length} columns\n${s}`),
            }
          : built;
      },
    };
  },
});

async function seeded(descriptor?: Descriptor) {
  const setup = await setupData(descriptor ? { descriptor } : {});
  await setup.behindTheBack(...ddl({ kind: 'createTable', table: peopleTable() }));
  return setup;
}

type Setup = Awaited<ReturnType<typeof seeded>>;

const setLevel = (setup: Setup, safeMode: 'readOnly' | 'confirmDestructive' | 'off') => {
  const config = setup.store.connections.get('conn-1');
  if (!config) throw new Error('missing config');
  setup.store.connections.save({ ...config, safeMode });
};

const columnsOf = async (setup: Setup) =>
  (await setup.internals.schema.table(people)).columns.map((c) => c.name);

const failSecond = (setup: Setup) => {
  let seen = 0;
  setup.fake.server.failures.execute = (sql) =>
    sql.startsWith('ALTER') && ++seen === 2
      ? { code: 'QUERY_ERROR', message: 'boom', retryable: false }
      : null;
};

describe('structure.preview', () => {
  it('builds the statements from the current structure, with warnings, transactional and no confirmation at off', async () => {
    const setup = await seeded();
    const op: StructureOperation = {
      kind: 'alterTable',
      ref: people,
      changes: [{ kind: 'dropColumn', name: 'email' }],
    };
    const preview = await setup.internals.structure.preview('conn-1', null, op);
    const expected = dialect.structure(op, await setup.internals.schema.table(people));
    expect(preview).toEqual({ ...expected, confirmation: null });
    expect(preview.warnings).toEqual(['Dropping column "email" deletes its data.']);
  });

  it('passes the current structure to the dialect', async () => {
    const setup = await seeded(structureAware);
    const preview = await setup.internals.structure.preview('conn-1', null, addTwo);
    expect(preview.statements[0]).toMatch(/^-- 3 columns\n/);
  });

  it('returns the confirmation for origin structure when the level asks for one', async () => {
    const setup = await seeded();
    setLevel(setup, 'confirmDestructive');
    const preview = await setup.internals.structure.preview('conn-1', null, {
      kind: 'dropObject',
      ref: people,
      cascade: false,
    });
    expect(preview.confirmation).toMatchObject({ status: 'needsConfirmation', level: 'confirmDestructive' });
  });

  it('reports transactional false when the engine has no transactional DDL', async () => {
    const setup = await seeded(nonTransactional);
    await expect(setup.internals.structure.preview('conn-1', null, addTwo)).resolves.toMatchObject({
      transactional: false,
    });
  });

  it('rejects READ_ONLY_VIOLATION at level readOnly', async () => {
    const setup = await seeded();
    setLevel(setup, 'readOnly');
    await expect(setup.internals.structure.preview('conn-1', null, addTwo)).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
  });
});

describe('structure.apply', () => {
  it('runs the statements in one transaction on browse, then drops the caches and emits schema.invalidated', async () => {
    const setup = await seeded();
    expect(await columnsOf(setup)).toEqual(['id', 'name', 'email']);
    const { statements } = await setup.internals.structure.preview('conn-1', null, addTwo);
    const before = setup.consoleEntries({ sessionKey: 'browse' }).length;
    await expect(setup.internals.structure.apply('conn-1', null, addTwo)).resolves.toEqual({
      status: 'applied',
      executed: 2,
    });
    const ran = setup.consoleEntries({ sessionKey: 'browse' }).slice(before);
    expect(ran.map((e) => e.sql)).toEqual(['BEGIN', ...statements, 'COMMIT']);
    expect(ran.every((e) => e.origin === 'structure')).toBe(true);
    expect(await columnsOf(setup)).toEqual(['id', 'name', 'email', 'phone', 'city']);
    expect(setup.invalidations().at(-1)).toEqual({
      connectionId: 'conn-1',
      database: null,
      schema: 'public',
      ref: people,
    });
  });

  it('a transactional apply that fails rolls everything back and still invalidates', async () => {
    const setup = await seeded();
    await columnsOf(setup);
    failSecond(setup);
    await expect(setup.internals.structure.apply('conn-1', null, addTwo)).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      data: { executedStatements: 0 },
    });
    setup.fake.server.failures.execute = null;
    expect(setup.consoleEntries({ sessionKey: 'browse' }).at(-1)?.sql).toBe('ROLLBACK');
    expect(await columnsOf(setup)).toEqual(['id', 'name', 'email']);
    expect(setup.invalidations()).toHaveLength(1);
  });

  it('without transactional DDL runs statement by statement and reports how far a failure got', async () => {
    const setup = await seeded(nonTransactional);
    await columnsOf(setup);
    failSecond(setup);
    await expect(setup.internals.structure.apply('conn-1', null, addTwo)).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      data: { executedStatements: 1 },
    });
    setup.fake.server.failures.execute = null;
    expect(setup.consoleEntries({ sessionKey: 'browse' }).map((e) => e.sql)).not.toContain('BEGIN');
    // The first statement stays applied, and the cache shows it.
    expect(await columnsOf(setup)).toEqual(['id', 'name', 'email', 'phone']);
    expect(setup.invalidations()).toHaveLength(1);
  });

  it('applies operations without a table: create table, schema', async () => {
    const setup = await seeded();
    await setup.internals.schema.objects('conn-1', null, 'public');
    const create: StructureOperation = {
      kind: 'createTable',
      table: { ...peopleTable(), name: 'friends' },
    };
    await expect(setup.internals.structure.apply('conn-1', null, create)).resolves.toEqual({
      status: 'applied',
      executed: 1,
    });
    expect((await setup.internals.schema.objects('conn-1', null, 'public')).map((o) => o.ref.name)).toEqual([
      'friends',
      'people',
    ]);
    expect(setup.invalidations().at(-1)).toMatchObject({ schema: 'public', ref: null });
  });

  it('returns the confirmation without a token, accepts the preview token once', async () => {
    const setup = await seeded();
    setLevel(setup, 'confirmDestructive');
    const op: StructureOperation = {
      kind: 'truncateTable',
      ref: people,
      restartIdentity: false,
      cascade: false,
    };
    await expect(setup.internals.structure.apply('conn-1', null, op)).resolves.toMatchObject({
      status: 'needsConfirmation',
    });
    const { confirmation } = await setup.internals.structure.preview('conn-1', null, op);
    await expect(
      setup.internals.structure.apply('conn-1', null, op, confirmation?.token),
    ).resolves.toMatchObject({
      status: 'applied',
    });
    await expect(
      setup.internals.structure.apply('conn-1', null, op, confirmation?.token),
    ).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
  });

  it('refuses a token from the preview of another operation', async () => {
    const setup = await seeded();
    setLevel(setup, 'confirmDestructive');
    const { confirmation } = await setup.internals.structure.preview('conn-1', null, {
      kind: 'truncateTable',
      ref: people,
      restartIdentity: false,
      cascade: false,
    });
    await expect(
      setup.internals.structure.apply(
        'conn-1',
        null,
        { kind: 'dropObject', ref: people, cascade: false },
        confirmation?.token,
      ),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });
    expect(await columnsOf(setup)).toHaveLength(3);
  });

  it('refuses when the table changed between preview and apply', async () => {
    const setup = await seeded(structureAware);
    await setup.internals.structure.preview('conn-1', null, addTwo);
    await setup.behindTheBack(
      ...ddl({ kind: 'alterTable', ref: people, changes: [{ kind: 'dropColumn', name: 'email' }] }),
    );
    await expect(setup.internals.structure.apply('conn-1', null, addTwo)).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
  });

  it('rejects READ_ONLY_VIOLATION at level readOnly and NOT_FOUND when the connection is closed', async () => {
    const setup = await seeded();
    setLevel(setup, 'readOnly');
    await expect(setup.internals.structure.apply('conn-1', null, addTwo)).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
    await setup.runtime.connections.close('conn-1', windowA);
    await expect(setup.internals.structure.apply('conn-1', null, addTwo)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('structure: the database an operation targets', () => {
  it('builds an ALTER from the table in the database the apply runs in', async () => {
    const setup = await setupData({ descriptor: structureAware, fake: { databases: ['postgres', 'other'] } });
    await setup.behindTheBack(...ddl({ kind: 'createTable', table: peopleTable() }));
    const other = await setup.internals.connections.session('conn-1', 'tab:other', { database: 'other' });
    for (const sql of ddl({
      kind: 'createTable',
      table: { ...peopleTable(), columns: peopleTable().columns.slice(0, 2) },
    }))
      await other.execute(sql, {
        origin: 'editor',
        signal: new AbortController().signal,
        batchSize: 10,
        onColumns: () => undefined,
        onRows: () => Promise.resolve(),
      });
    const preview = await setup.internals.structure.preview('conn-1', 'other', addTwo);
    expect(preview.statements[0]).toMatch(/^-- 2 columns\n/);
  });
});
