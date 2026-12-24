import type { ObjectRef, RowChange } from '@suite/contracts';
import { createFakeDialect, fakeSql, type FakeDriver } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { windowA } from '../runtime/fakes';
import { column, ddl, peopleTable, setupData, tableDef } from '../schema/setup';

// edits.* (spec 01 §4.4, 02 §5.13): what you review is what runs, in one transaction on `browse`.

const people: ObjectRef = {
  connectionId: 'conn-1',
  database: null,
  schema: 'public',
  name: 'people',
  kind: 'table',
};
const dialect = createFakeDialect();

/** FakeDriver with a different RETURNING capability (MySQL has none). */
const withReturning = (returning: 'full' | 'insertDelete' | 'none') => (fake: FakeDriver) => ({
  ...fake.descriptor,
  capabilitiesFor: (server: Parameters<FakeDriver['descriptor']['capabilitiesFor']>[0]) => ({
    ...fake.descriptor.capabilitiesFor(server),
    returning,
  }),
});

async function seeded(options: Parameters<typeof setupData>[0] = {}) {
  const setup = await setupData(options);
  await setup.behindTheBack(...ddl({ kind: 'createTable', table: peopleTable() }));
  await setup.internals.edits.commit(people, [
    { op: 'insert', values: { name: 'Ada', email: 'ada@example.com' } },
    { op: 'insert', values: { name: 'Grace', email: null } },
  ]);
  return setup;
}

const setLevel = (
  setup: Awaited<ReturnType<typeof seeded>>,
  safeMode: 'readOnly' | 'confirmWrites' | 'off',
) => {
  const config = setup.store.connections.get('conn-1');
  if (!config) throw new Error('missing config');
  setup.store.connections.save({ ...config, safeMode });
};

const rowsOf = (setup: Awaited<ReturnType<typeof seeded>>) =>
  setup.fake.server.rows('postgres', 'public', 'people');

const rename: RowChange[] = [{ op: 'update', key: { id: 1 }, set: { name: 'Ada L.' } }];

describe('edits.preview', () => {
  it('generates the statements with the dialect and the key columns, RETURNING where the engine can', async () => {
    const setup = await seeded();
    const structure = await setup.internals.schema.table(people);
    const preview = await setup.internals.edits.preview(people, rename);
    expect(preview.statements).toEqual(
      dialect.rowChanges({ ref: people, structure, keyColumns: ['id'], changes: rename, returning: true }),
    );
    expect(preview.confirmation).toBeNull();
  });

  it('returns the confirmation the level asks for, for origin grid on browse', async () => {
    const setup = await seeded();
    setLevel(setup, 'confirmWrites');
    const preview = await setup.internals.edits.preview(people, rename);
    expect(preview.confirmation).toMatchObject({
      status: 'needsConfirmation',
      level: 'confirmWrites',
      statements: [{ index: 0, sql: preview.statements[0] }],
    });
  });

  it('rejects READ_ONLY_VIOLATION at level readOnly', async () => {
    const setup = await seeded();
    setLevel(setup, 'readOnly');
    await expect(setup.internals.edits.preview(people, rename)).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
  });

  it('rejects NOT_EDITABLE for a table without a key and for a view', async () => {
    const setup = await seeded();
    await setup.behindTheBack(
      ...ddl({ kind: 'createTable', table: tableDef('loose', [column('a')]) }),
      fakeSql.createView({ schema: 'public', name: 'v_people' }, { schema: 'public', name: 'people' }),
    );
    await expect(
      setup.internals.edits.preview({ ...people, name: 'loose' }, [{ op: 'delete', key: { a: 'x' } }]),
    ).rejects.toMatchObject({ code: 'NOT_EDITABLE' });
    await expect(
      setup.internals.edits.preview({ ...people, name: 'v_people', kind: 'view' }, rename),
    ).rejects.toMatchObject({ code: 'NOT_EDITABLE' });
    await expect(
      setup.internals.edits.commit({ ...people, name: 'loose' }, [{ op: 'delete', key: { a: 'x' } }]),
    ).rejects.toMatchObject({ code: 'NOT_EDITABLE' });
  });
});

describe('edits.commit', () => {
  it('runs the previewed statements in one transaction on browse and returns the RETURNING rows', async () => {
    const setup = await seeded();
    const changes: RowChange[] = [
      { op: 'update', key: { id: 1 }, set: { email: 'ada@lovelace.dev' } },
      { op: 'insert', values: { name: 'Linus' } },
      { op: 'delete', key: { id: 2 } },
    ];
    const { statements } = await setup.internals.edits.preview(people, changes);
    const before = setup.consoleEntries().length;
    const committed = await setup.internals.edits.commit(people, changes);
    expect(committed).toEqual({
      status: 'applied',
      results: [
        { index: 0, rowsAffected: 1, row: { id: 1, name: 'Ada', email: 'ada@lovelace.dev' } },
        { index: 1, rowsAffected: 1, row: { id: 3, name: 'Linus', email: null } },
        { index: 2, rowsAffected: 1, row: { id: 2, name: 'Grace', email: null } },
      ],
    });
    const ran = setup
      .consoleEntries()
      .slice(before)
      .filter((e) => e.sessionKey !== 'meta');
    expect(ran.map((e) => e.sql)).toEqual(['BEGIN', ...statements, 'COMMIT']);
    expect(ran.every((e) => e.sessionKey === 'browse' && e.origin === 'grid')).toBe(true);
    expect(rowsOf(setup)).toEqual([
      [1, 'Ada', 'ada@lovelace.dev'],
      [3, 'Linus', null],
    ]);
  });

  it('without RETURNING, re-selects by key: lastInsertId for auto-increment inserts, the new key after an update', async () => {
    const setup = await seeded({ descriptor: withReturning('none') });
    const changes: RowChange[] = [
      { op: 'insert', values: { name: 'Linus' } },
      { op: 'update', key: { id: 1 }, set: { id: 10, name: 'Ada L.' } },
      { op: 'delete', key: { id: 2 } },
    ];
    const { statements } = await setup.internals.edits.preview(people, changes);
    expect(statements.some((s) => s.includes('RETURNING'))).toBe(false);
    const committed = await setup.internals.edits.commit(people, changes);
    expect(committed).toEqual({
      status: 'applied',
      results: [
        { index: 0, rowsAffected: 1, row: { id: 3, name: 'Linus', email: null } },
        { index: 1, rowsAffected: 1, row: { id: 10, name: 'Ada L.', email: 'ada@example.com' } },
        { index: 2, rowsAffected: 1, row: null },
      ],
    });
  });

  it('re-selects an insert by the key values it was given', async () => {
    const setup = await seeded({ descriptor: withReturning('none') });
    const committed = await setup.internals.edits.commit(people, [
      { op: 'insert', values: { id: 42, name: 'Hopper' } },
    ]);
    expect(committed).toMatchObject({ results: [{ row: { id: 42, name: 'Hopper' } }] });
  });

  it.each(['full', 'none'] as const)(
    'returns rows windowed as a result page shows them, so large values stay previews (returning: %s)',
    async (returning) => {
      const setup = await setupData({ descriptor: withReturning(returning) });
      const docs: ObjectRef = { ...people, name: 'docs' };
      const table = tableDef(
        'docs',
        [column('id', 'integer', { nullable: false }), column('body'), column('blob', 'bytea')],
        {
          primaryKey: ['id'],
        },
      );
      await setup.behindTheBack(...ddl({ kind: 'createTable', table }));
      const body = 'x'.repeat(1024 * 1024);
      const blob = { $t: 'bytes' as const, base64: Buffer.alloc(10 * 1024, 7).toString('base64') };
      const committed = await setup.internals.edits.commit(docs, [
        { op: 'insert', values: { id: 1, body, blob } },
      ]);

      const page = await setup.internals.table.page(
        { ref: docs, filters: null, sort: [], offset: 0, limit: 100 },
        windowA,
      );
      const [shown = []] = page.rows;
      const pageRow = Object.fromEntries(page.result.columns.map((c, i) => [c.name, shown[i]]));
      expect(pageRow).toMatchObject({
        body: { $t: 'large', kind: 'text', size: 1024 * 1024 },
        blob: { $t: 'binary', size: 10 * 1024 },
      });
      expect(committed).toEqual({
        status: 'applied',
        results: [{ index: 0, rowsAffected: 1, row: pageRow }],
      });
    },
  );

  it('a failure rolls back every change and reports which one failed', async () => {
    const setup = await seeded();
    const before = rowsOf(setup);
    setup.fake.server.failures.execute = (sql) =>
      sql.startsWith('DELETE') ? { code: 'QUERY_ERROR', message: 'boom', retryable: false } : null;
    await expect(
      setup.internals.edits.commit(people, [
        { op: 'update', key: { id: 1 }, set: { name: 'changed' } },
        { op: 'delete', key: { id: 2 } },
      ]),
    ).rejects.toMatchObject({ code: 'QUERY_ERROR', data: { index: 1 } });
    setup.fake.server.failures.execute = null;
    expect(rowsOf(setup)).toEqual(before);
    expect(setup.consoleEntries({ sessionKey: 'browse' }).at(-1)?.sql).toBe('ROLLBACK');
    const browse = await setup.internals.connections.session('conn-1', 'browse');
    expect(browse.state().transaction).toBe('idle');
  });

  // Hunt 8 F2: a row deleted, or given another key, since the page loaded. The UPDATE or DELETE by its key matches
  // nothing, so the save must fail and leave the edits to the user.
  it.each(['full', 'none'] as const)(
    'refuses an update or a delete that matched no row, and rolls everything back (returning: %s)',
    async (returning) => {
      const setup = await seeded({ descriptor: withReturning(returning) });
      // Another client deletes Grace.
      await setup.internals.edits.commit(people, [{ op: 'delete', key: { id: 2 } }]);
      const before = rowsOf(setup);
      for (const gone of [
        { op: 'update', key: { id: 2 }, set: { name: 'Grace H.' } },
        { op: 'delete', key: { id: 2 } },
      ] satisfies RowChange[]) {
        await expect(
          setup.internals.edits.commit(people, [
            { op: 'update', key: { id: 1 }, set: { name: 'changed' } },
            gone,
          ]),
        ).rejects.toMatchObject({
          code: 'NOT_FOUND',
          message: expect.stringMatching(/no longer/) as unknown,
          data: { index: 1 },
        });
        expect(rowsOf(setup)).toEqual(before);
        expect(setup.consoleEntries({ sessionKey: 'browse' }).at(-1)?.sql).toBe('ROLLBACK');
      }
    },
  );

  it('returns the confirmation when the level asks for one and no token is given', async () => {
    const setup = await seeded();
    setLevel(setup, 'confirmWrites');
    await expect(setup.internals.edits.commit(people, rename)).resolves.toMatchObject({
      status: 'needsConfirmation',
    });
    expect(rowsOf(setup)?.[0]?.[1]).toBe('Ada');
  });

  it('accepts the preview token once', async () => {
    const setup = await seeded();
    setLevel(setup, 'confirmWrites');
    const { confirmation } = await setup.internals.edits.preview(people, rename);
    const token = confirmation?.token;
    await expect(setup.internals.edits.commit(people, rename, token)).resolves.toMatchObject({
      status: 'applied',
    });
    await expect(setup.internals.edits.commit(people, rename, token)).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
  });

  it('refuses a token from a preview of other changes', async () => {
    const setup = await seeded();
    setLevel(setup, 'confirmWrites');
    const { confirmation } = await setup.internals.edits.preview(people, rename);
    await expect(
      setup.internals.edits.commit(people, [{ op: 'delete', key: { id: 1 } }], confirmation?.token),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });
    expect(rowsOf(setup)).toHaveLength(2);
  });

  it('refuses when the table changed between preview and commit, with a token', async () => {
    const setup = await seeded();
    setLevel(setup, 'confirmWrites');
    const changes: RowChange[] = [{ op: 'insert', values: { email: 'x@example.com', name: 'X' } }];
    const { confirmation } = await setup.internals.edits.preview(people, changes);
    // Another client reorders the columns: the same changes now give other SQL.
    await setup.behindTheBack(
      ...ddl({ kind: 'alterTable', ref: people, changes: [{ kind: 'dropColumn', name: 'name' }] }),
      ...ddl({
        kind: 'alterTable',
        ref: people,
        changes: [{ kind: 'addColumn', column: column('name') }],
      }),
    );
    await expect(setup.internals.edits.commit(people, changes, confirmation?.token)).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
  });

  it('refuses when the table changed between preview and commit, without a confirmation level', async () => {
    const setup = await seeded();
    const changes: RowChange[] = [{ op: 'insert', values: { email: 'x@example.com', name: 'X' } }];
    await setup.internals.edits.preview(people, changes);
    await setup.behindTheBack(
      ...ddl({ kind: 'alterTable', ref: people, changes: [{ kind: 'dropColumn', name: 'name' }] }),
      ...ddl({ kind: 'alterTable', ref: people, changes: [{ kind: 'addColumn', column: column('name') }] }),
    );
    await expect(setup.internals.edits.commit(people, changes)).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
    expect(rowsOf(setup)).toHaveLength(2);
  });

  it('rejects READ_ONLY_VIOLATION at level readOnly', async () => {
    const setup = await seeded();
    setLevel(setup, 'readOnly');
    await expect(setup.internals.edits.commit(people, rename)).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
  });

  it('rejects NOT_FOUND when the connection is closed', async () => {
    const setup = await seeded();
    await setup.runtime.connections.close('conn-1', windowA);
    await expect(setup.internals.edits.commit(people, rename)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
