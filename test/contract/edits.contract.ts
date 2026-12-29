import { expect } from 'vitest';

import { contract } from './_harness';
import { setSafeMode, withItems } from './_harness/live';

// edits.* (spec 02 §5.13). Owner: WP 1.6. Cases run on a SQLite table each case creates through the API.

contract('edits', ({ test }) => {
  test('previews exact statements and commits exactly those, returning the rows', async ({
    core,
    target,
  }) => {
    const { ref } = await withItems(core, target, 2);
    const changes = [
      { op: 'update' as const, key: { id: 1 }, set: { label: 'first' } },
      { op: 'insert' as const, values: { label: 'third' } },
      { op: 'delete' as const, key: { id: 2 } },
    ];
    const preview = await core.edits.preview({ ref, changes });
    expect(preview.statements).toHaveLength(3);
    expect(preview.statements[0]).toMatch(/^UPDATE /);
    expect(preview.confirmation).toBeNull();
    const committed = await core.edits.commit({ ref, changes });
    expect(committed).toMatchObject({
      status: 'applied',
      results: [
        { index: 0, rowsAffected: 1, row: { id: 1, label: 'first' } },
        { index: 1, rowsAffected: 1, row: { id: 3, label: 'third' } },
        { index: 2, rowsAffected: 1 },
      ],
    });
    const page = await core.table.page({ ref, filters: null, sort: [], offset: 0, limit: 10 });
    expect(page.rows).toEqual([
      [1, 'first'],
      [3, 'third'],
    ]);
  });

  test('asks for confirmation when the level requires it and accepts the preview token once', async ({
    core,
    target,
  }) => {
    const { connectionId, ref } = await withItems(core, target, 1);
    await setSafeMode(core, connectionId, 'confirmWrites');
    const changes = [{ op: 'update' as const, key: { id: 1 }, set: { label: 'x' } }];
    await expect(core.edits.commit({ ref, changes })).resolves.toMatchObject({ status: 'needsConfirmation' });
    const { confirmation } = await core.edits.preview({ ref, changes });
    expect(confirmation).toMatchObject({ status: 'needsConfirmation', level: 'confirmWrites' });
    const token = confirmation?.token ?? '';
    await expect(core.edits.commit({ ref, changes, confirmationToken: token })).resolves.toMatchObject({
      status: 'applied',
    });
    await expect(core.edits.commit({ ref, changes, confirmationToken: token })).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
  });

  // Hunt 8 F2: a row deleted since the grid loaded it. Its UPDATE or DELETE matches nothing: never "saved".
  test('rejects NOT_FOUND for an update or a delete that matched no row, applying nothing', async ({
    core,
    target,
  }) => {
    const { ref } = await withItems(core, target, 2);
    await core.edits.commit({ ref, changes: [{ op: 'delete', key: { id: 2 } }] });
    for (const gone of [
      { op: 'update' as const, key: { id: 2 }, set: { label: 'gone' } },
      { op: 'delete' as const, key: { id: 2 } },
    ]) {
      const changes = [{ op: 'update' as const, key: { id: 1 }, set: { label: 'changed' } }, gone];
      await expect(core.edits.commit({ ref, changes })).rejects.toMatchObject({
        code: 'NOT_FOUND',
        data: { index: 1 },
      });
    }
    const page = await core.table.page({ ref, filters: null, sort: [], offset: 0, limit: 10 });
    expect(page.rows).toEqual([[1, 'item 1']]);
  });

  test('rejects READ_ONLY_VIOLATION on a read-only connection', async ({ core, target }) => {
    const { connectionId, ref } = await withItems(core, target, 1);
    await setSafeMode(core, connectionId, 'readOnly');
    await expect(
      core.edits.preview({ ref, changes: [{ op: 'delete', key: { id: 1 } }] }),
    ).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
  });

  test('rejects NOT_EDITABLE for a table without a key', async ({ core, target }) => {
    const { connectionId, ref } = await withItems(core, target, 0);
    const loose = { ...ref, name: 'contract_loose' };
    await core.structure.apply({
      connectionId,
      database: null,
      op: {
        kind: 'createTable',
        table: {
          database: null,
          schema: null,
          name: loose.name,
          columns: [
            {
              name: 'a',
              dataType: 'TEXT',
              nullable: true,
              default: { kind: 'none' },
              autoIncrement: false,
              comment: null,
              collation: null,
            },
          ],
          primaryKey: null,
          indexes: [],
          foreignKeys: [],
          checks: [],
          uniques: [],
          comment: null,
          options: {},
        },
      },
    });
    await expect(core.table.key({ ref: loose })).resolves.toEqual({ keyColumns: null, reason: 'noKey' });
    await expect(
      core.edits.preview({ ref: loose, changes: [{ op: 'delete', key: { a: 'x' } }] }),
    ).rejects.toMatchObject({ code: 'NOT_EDITABLE' });
  });

  test('answers NOT_FOUND for a connection that is not open', async ({ core }) => {
    const ref = {
      connectionId: 'no-such-connection',
      database: null,
      schema: null,
      name: 't',
      kind: 'table' as const,
    };
    await expect(core.edits.preview({ ref, changes: [] })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
