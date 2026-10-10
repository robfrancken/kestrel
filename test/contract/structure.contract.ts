import { expect } from 'vitest';

import { contract, nextEvent } from './_harness';
import { setSafeMode, withItems } from './_harness/live';

// structure.* (spec 02 §5.14). Owner: WP 1.6. Cases run on a SQLite table each case creates through the API.

const addNote = (ref: Awaited<ReturnType<typeof withItems>>['ref']) => ({
  kind: 'alterTable' as const,
  ref,
  changes: [
    {
      kind: 'addColumn' as const,
      column: {
        name: 'note',
        dataType: 'TEXT',
        nullable: true,
        default: { kind: 'none' as const },
        autoIncrement: false,
        comment: null,
        collation: null,
      },
    },
  ],
});

contract('structure', ({ test }) => {
  test('previews and applies a change, then emits schema.invalidated', async ({ core, target }) => {
    const { connectionId, ref } = await withItems(core, target, 1);
    const op = addNote(ref);
    const preview = await core.structure.preview({ connectionId, database: null, op });
    expect(preview).toMatchObject({ transactional: true, confirmation: null });
    expect(preview.statements).toHaveLength(1);
    expect(preview.statements[0]).toMatch(/^ALTER TABLE /);
    const invalidated = nextEvent(core, 'schema.invalidated');
    await expect(core.structure.apply({ connectionId, database: null, op })).resolves.toEqual({
      status: 'applied',
      executed: 1,
    });
    expect(await invalidated).toMatchObject({ connectionId, ref: { name: ref.name } });
    const structure = await core.schema.table({ ref });
    expect(structure.columns.map((c) => c.name)).toEqual(['id', 'label', 'note']);
  });

  test('asks for confirmation of a destructive change and accepts the preview token once', async ({
    core,
    target,
  }) => {
    const { connectionId, ref } = await withItems(core, target, 1);
    await setSafeMode(core, connectionId, 'confirmDestructive');
    const op = { kind: 'dropObject' as const, ref, cascade: false };
    await expect(core.structure.apply({ connectionId, database: null, op })).resolves.toMatchObject({
      status: 'needsConfirmation',
    });
    const { confirmation, warnings } = await core.structure.preview({ connectionId, database: null, op });
    expect(Array.isArray(warnings)).toBe(true);
    const token = confirmation?.token ?? '';
    await expect(
      core.structure.apply({ connectionId, database: null, op, confirmationToken: token }),
    ).resolves.toMatchObject({ status: 'applied' });
    await expect(
      core.structure.apply({ connectionId, database: null, op, confirmationToken: token }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });
  });

  test('rejects READ_ONLY_VIOLATION on a read-only connection', async ({ core, target }) => {
    const { connectionId, ref } = await withItems(core, target, 0);
    await setSafeMode(core, connectionId, 'readOnly');
    await expect(
      core.structure.preview({ connectionId, database: null, op: addNote(ref) }),
    ).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
  });

  test('answers NOT_FOUND for a connection that is not open', async ({ core }) => {
    await expect(
      core.structure.preview({
        connectionId: 'no-such-connection',
        database: null,
        op: { kind: 'createSchema', database: null, name: 's' },
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
