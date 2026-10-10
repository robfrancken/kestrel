import type { ObjectRef, StructureOperation, TableChange } from '@suite/contracts';
import type { FakeDriver } from '@suite/driver-api';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { column, ddl, peopleTable, setupData, tableDef } from '../schema/setup';

// Acceptance criterion 3: for random structure operations, structure.apply runs exactly the statements
// structure.preview showed.

const people: ObjectRef = {
  connectionId: 'conn-1',
  database: null,
  schema: 'public',
  name: 'people',
  kind: 'table',
};

const name = fc.oneof(
  fc.stringMatching(/^[a-z][a-z0-9_]{0,10}$/),
  fc.constantFrom('select', 'Mixed Case', 'with"quote', 'naïve'),
);
const existing = fc.constantFrom('id', 'name', 'email');

const change: fc.Arbitrary<TableChange> = fc.oneof(
  name.map((n): TableChange => ({ kind: 'addColumn', column: column(n) })),
  existing.map((n): TableChange => ({ kind: 'dropColumn', name: n })),
  fc.tuple(existing, name).map(([n, newName]): TableChange => ({ kind: 'renameColumn', name: n, newName })),
  fc.option(fc.string({ maxLength: 20 })).map((comment): TableChange => ({ kind: 'setComment', comment })),
  fc
    .tuple(fc.option(name), existing, fc.boolean())
    .map(([n, col, unique]): TableChange => ({
      kind: 'addIndex',
      index: { name: n, columns: [{ name: col }], unique },
    })),
);

const operation: fc.Arbitrary<StructureOperation> = fc.oneof(
  fc.array(change, { minLength: 1, maxLength: 4 }).map((changes): StructureOperation => ({
    kind: 'alterTable',
    ref: people,
    changes,
  })),
  name.map((n): StructureOperation => ({
    kind: 'createTable',
    table: tableDef(n, [column('a'), column('b')]),
  })),
  fc.boolean().map((restartIdentity): StructureOperation => ({
    kind: 'truncateTable',
    ref: people,
    restartIdentity,
    cascade: false,
  })),
  name.map((n): StructureOperation => ({ kind: 'createSchema', database: null, name: n })),
  name.map((newName): StructureOperation => ({ kind: 'renameObject', ref: people, newName })),
);

const CONTROL = new Set(['BEGIN', 'COMMIT', 'ROLLBACK']);

async function property(descriptor?: (fake: FakeDriver) => FakeDriver['descriptor']) {
  const setup = await setupData(descriptor ? { descriptor } : {});
  await fc.assert(
    fc.asyncProperty(operation, async (op) => {
      // Every run starts from the same table.
      await setup
        .behindTheBack(...ddl({ kind: 'dropObject', ref: people, cascade: false }))
        .catch(() => undefined);
      await setup.behindTheBack(...ddl({ kind: 'createTable', table: peopleTable() }));
      const { statements } = await setup.internals.structure.preview('conn-1', null, op);
      const before = setup.consoleEntries().length;
      const outcome = await setup.internals.structure
        .apply('conn-1', null, op)
        .catch((error: unknown) => error);
      const ran = setup
        .consoleEntries()
        .slice(before)
        .filter((e) => e.sessionKey === 'browse' && !CONTROL.has(e.sql))
        .map((e) => e.sql);
      if (outcome instanceof Error) {
        // Only the database may refuse (a duplicate name, say), and only part-way: never the identity check.
        expect(outcome).not.toMatchObject({ code: 'CONFIRMATION_INVALID' });
        expect(statements.slice(0, ran.length)).toEqual(ran);
      } else expect(ran).toEqual(statements);
      // Renamed or not, clear the way for the next run.
      if (op.kind === 'renameObject')
        await setup
          .behindTheBack(...ddl({ kind: 'dropObject', ref: { ...people, name: op.newName }, cascade: false }))
          .catch(() => undefined);
    }),
    { numRuns: 60 },
  );
}

describe('structure: what you review is what runs', () => {
  it('apply runs exactly the previewed statements (transactional DDL)', async () => {
    await property();
  });

  it('apply runs exactly the previewed statements (statement by statement)', async () => {
    await property((fake) => ({
      ...fake.descriptor,
      capabilitiesFor: (server) => ({ ...fake.descriptor.capabilitiesFor(server), transactionalDdl: false }),
    }));
  });
});
