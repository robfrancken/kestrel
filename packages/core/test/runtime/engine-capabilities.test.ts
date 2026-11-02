import type { DriverCapabilities, ObjectRef, StructureOperation } from '@suite/contracts';
import { createFakeDialect, type DriverDescriptor, type FakeDriver } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { windowA } from './fakes';
import { column, ddl, peopleTable, setupData } from '../schema/setup';

// WP 5.5 PR 6 (plan §2.12; review of #484): what the core does for an engine that declares the 2.46.0 capabilities
// (ClickHouse), checked with the fake driver declaring each, and once more without it, where nothing changes.

const people: ObjectRef = {
  connectionId: 'conn-1',
  database: null,
  schema: 'public',
  name: 'people',
  kind: 'table',
};

/** The fake, declaring `extra` both as its info and as each session's capabilities. */
const declaring =
  (extra: Partial<DriverCapabilities>) =>
  (fake: FakeDriver): DriverDescriptor => ({
    ...fake.descriptor,
    info: { ...fake.descriptor.info, capabilities: { ...fake.descriptor.info.capabilities, ...extra } },
    capabilitiesFor: (server) => ({ ...fake.descriptor.capabilitiesFor(server), ...extra }),
  });

async function seeded(extra?: Partial<DriverCapabilities>) {
  const setup = await setupData(extra ? { descriptor: declaring(extra) } : {});
  await setup.behindTheBack(...ddl({ kind: 'createTable', table: peopleTable() }));
  return setup;
}

const page = { ref: people, filters: null, sort: [], offset: 0, limit: 100 };
const unsupported = (text: RegExp): unknown =>
  expect.objectContaining({ code: 'UNSUPPORTED', message: expect.stringMatching(text) as unknown });

describe('rowEdits: false', () => {
  it('a table page and a query result are never editable, with asyncMutations', async () => {
    const setup = await seeded({ rowEdits: false });
    const { result } = await setup.internals.table.page(page, windowA);
    expect(result).toMatchObject({ editable: null, notEditableReason: 'asyncMutations' });
    const run = await setup.runToEnd(createFakeDialect().select({ ...page, columns: null }));
    const opened = run.events.find((e) => e.event === 'query.resultOpened')?.payload as {
      result: { notEditableReason: string | null };
    };
    expect(opened.result.notEditableReason).toBe('asyncMutations');
  });

  it('edits.preview and edits.commit refuse with UNSUPPORTED', async () => {
    const setup = await seeded({ rowEdits: false });
    const changes = [{ op: 'insert' as const, values: { name: 'Ada' } }];
    await expect(setup.internals.edits.preview(people, changes)).rejects.toEqual(
      unsupported(/background mutations/),
    );
    await expect(setup.internals.edits.commit(people, changes)).rejects.toEqual(
      unsupported(/background mutations/),
    );
  });

  it('without the field, a table with a key stays editable', async () => {
    const setup = await seeded();
    const { result } = await setup.internals.table.page(page, windowA);
    expect(result.notEditableReason).toBeNull();
    expect(result.editable).not.toBeNull();
  });
});

describe('structureOperations, structureChanges and alterColumnParts', () => {
  const lists = {
    structureOperations: ['alterTable', 'createTable'],
    structureChanges: ['addColumn', 'alterColumn', 'setComment'],
    alterColumnParts: ['comment'],
  } satisfies Partial<DriverCapabilities>;
  const alter = (
    ...changes: Extract<StructureOperation, { kind: 'alterTable' }>['changes']
  ): StructureOperation => ({
    kind: 'alterTable',
    ref: people,
    changes,
  });
  /** people's `name` column as it is, with `patch`. */
  const name = (patch: Partial<ReturnType<typeof column>> = {}) =>
    ({ kind: 'alterColumn', name: 'name', column: { ...peopleTable().columns[1]!, ...patch } }) as const;

  it('refuses an operation or a change the engine doesn’t list, naming it', async () => {
    const setup = await seeded(lists);
    const preview = (op: StructureOperation) => setup.internals.structure.preview('conn-1', null, op);
    await expect(preview({ kind: 'dropObject', ref: people, cascade: false })).rejects.toEqual(
      unsupported(/dropObject/),
    );
    await expect(
      preview(alter({ kind: 'addIndex', index: { name: null, columns: [{ name: 'name' }], unique: false } })),
    ).rejects.toEqual(unsupported(/addIndex/));
    await expect(preview(alter({ kind: 'addColumn', column: column('note') }))).resolves.toMatchObject({
      statements: expect.any(Array) as unknown,
    });
  });

  it('refuses an alterColumn that changes a part not listed, naming it; a comment alone is fine', async () => {
    const setup = await seeded(lists);
    const preview = (op: StructureOperation) => setup.internals.structure.preview('conn-1', null, op);
    const refusals: [Partial<ReturnType<typeof column>>, RegExp][] = [
      [{ dataType: 'varchar(20)' }, /type/],
      [{ nullable: true }, /nullable/],
      [{ default: { kind: 'expression', sql: "'x'" } }, /default/],
      [{ name: 'full_name' }, /name/],
      [{ autoIncrement: true }, /autoIncrement/],
      [{ collation: 'C' }, /collation/],
    ];
    for (const [patch, text] of refusals)
      await expect(preview(alter(name(patch))), JSON.stringify(patch)).rejects.toEqual(unsupported(text));
    await expect(preview(alter(name({ comment: 'Who they are' })))).resolves.toMatchObject({
      statements: expect.any(Array) as unknown,
    });
  });

  it('checks an alterColumn after a rename in the same change against the column it renames', async () => {
    const setup = await seeded({ ...lists, structureChanges: [...lists.structureChanges, 'renameColumn'] });
    const renamed = alter(
      { kind: 'renameColumn', name: 'name', newName: 'full_name' },
      // As the structure editor sends it: the alterColumn names the column by its new name.
      { ...name({ name: 'full_name', dataType: 'varchar(20)' }), name: 'full_name' },
    );
    await expect(setup.internals.structure.preview('conn-1', null, renamed)).rejects.toEqual(
      unsupported(/changes its type\./),
    );
  });

  it('without the lists, every operation and change goes to the dialect as before', async () => {
    const setup = await seeded();
    await expect(
      setup.internals.structure.preview('conn-1', null, alter(name({ dataType: 'varchar(20)' }))),
    ).resolves.toMatchObject({ statements: expect.any(Array) as unknown });
  });
});

describe('live progress', () => {
  it('onProgress becomes query.statementProgress: the first at once, at most 4 a second, and always the last', async () => {
    const progressing = (fake: FakeDriver): DriverDescriptor => ({
      ...fake.descriptor,
      async connect(params, signal) {
        const session = await fake.descriptor.connect(params, signal);
        const execute = session.execute.bind(session);
        session.execute = async (sql, opts) => {
          for (let i = 1; i <= 20; i++)
            opts.onProgress?.({ readRows: i * 10, readBytes: i * 80, totalRows: 200, elapsedMs: i });
          return execute(sql, opts);
        };
        return session;
      },
    });
    const setup = await setupData({ descriptor: progressing });
    const run = await setup.runToEnd('SELECT 1');
    const names = run.events.map((e) => e.event);
    const progress = run.events.filter((e) => e.event === 'query.statementProgress').map((e) => e.payload);
    expect(progress.length).toBeGreaterThanOrEqual(1);
    expect(progress.length).toBeLessThanOrEqual(2);
    expect(progress.at(-1)).toEqual({
      runId: run.runId,
      index: 0,
      progress: { readRows: 200, readBytes: 1600, totalRows: 200, elapsedMs: 20 },
    });
    expect(names.lastIndexOf('query.statementProgress')).toBeLessThan(
      names.indexOf('query.statementFinished'),
    );
  });
});
