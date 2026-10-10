import type { CellValue, EditValue, ObjectRef, RowChange } from '@suite/contracts';
import type { FakeDriver } from '@suite/driver-api';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { ddl, peopleTable, setupData } from '../schema/setup';

// Acceptance criterion 3: for random RowChange sets, edits.commit runs exactly the statements edits.preview showed.

const people: ObjectRef = {
  connectionId: 'conn-1',
  database: null,
  schema: 'public',
  name: 'people',
  kind: 'table',
};

const text = fc.oneof(
  fc.string({ maxLength: 12 }),
  fc.constantFrom("O'Brien", 'back\\slash', '"quoted"', 'naïve ☃', '', '%_'),
);
const editValue: fc.Arbitrary<EditValue> = fc.oneof(
  text,
  fc.constant(null),
  fc.constant({ $default: true as const }),
);
const id = fc.integer({ min: 1, max: 8 });
const key = id.map((v): Record<string, CellValue> => ({ id: v }));

const change: fc.Arbitrary<RowChange> = fc.oneof(
  fc.record({
    op: fc.constant('insert' as const),
    values: fc.record({ name: text, email: editValue }, { requiredKeys: ['name'] }),
  }),
  fc.record({
    op: fc.constant('update' as const),
    key,
    set: fc
      .record({ name: text, email: editValue }, { requiredKeys: [] })
      .filter((s) => Object.keys(s).length > 0),
  }),
  fc.record({ op: fc.constant('delete' as const), key }),
);

const CONTROL = new Set(['BEGIN', 'COMMIT', 'ROLLBACK']);

async function property(descriptor?: (fake: FakeDriver) => FakeDriver['descriptor']) {
  const setup = await setupData(descriptor ? { descriptor } : {});
  await setup.behindTheBack(...ddl({ kind: 'createTable', table: peopleTable() }));
  await fc.assert(
    fc.asyncProperty(fc.array(change, { minLength: 1, maxLength: 6 }), async (changes) => {
      const { statements } = await setup.internals.edits.preview(people, changes);
      const before = setup.consoleEntries().length;
      const outcome = await setup.internals.edits.commit(people, changes).catch((error: unknown) => error);
      const ran = setup
        .consoleEntries()
        .slice(before)
        .filter((e) => e.sessionKey === 'browse' && !CONTROL.has(e.sql) && !e.sql.startsWith('SELECT'))
        .map((e) => e.sql);
      if (outcome instanceof Error) {
        // Only the database may refuse (a NOT NULL column set to NULL, say), and only part-way: never the identity check.
        expect(outcome).not.toMatchObject({ code: 'CONFIRMATION_INVALID' });
        expect(statements.slice(0, ran.length)).toEqual(ran);
      } else expect(ran).toEqual(statements);
    }),
    { numRuns: 60 },
  );
}

describe('edits: what you review is what runs', () => {
  it('commit runs exactly the previewed statements (RETURNING)', async () => {
    await property();
  });

  it('commit runs exactly the previewed statements (no RETURNING, re-select by key)', async () => {
    await property((fake) => ({
      ...fake.descriptor,
      capabilitiesFor: (server) => ({ ...fake.descriptor.capabilitiesFor(server), returning: 'none' }),
    }));
  });
});
