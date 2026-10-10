import { afterEach, describe, expect, it } from 'vitest';

import { createItems, liveDatabase, server, type Server } from './live';

// edits.* against real servers: RETURNING on Postgres, RETURNING for inserts and deletes on MariaDB (re-select after
// an update), and on MySQL a re-select by key, with lastInsertId for auto-increment inserts.

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe.each([
  { target: server('pg14'), returning: 'full' },
  { target: server('mariadb118'), returning: 'insertDelete' },
  { target: server('mysql80'), returning: 'none' },
])('edits on $target.label', ({ target, returning }: { target: Server; returning: string }) => {
  it(`commits in one transaction and returns the rows (RETURNING: ${returning})`, async () => {
    const live = await liveDatabase(target);
    cleanups.push(live.cleanup);
    const ref = await createItems(live, target.engine);
    expect(live.runtime.connections.info('db')?.capabilities.returning).toBe(returning);
    const inserted = await live.internals.edits.commit(ref, [
      { op: 'insert', values: { label: 'one' } },
      { op: 'insert', values: { label: 'two' } },
    ]);
    expect(inserted).toEqual({
      status: 'applied',
      results: [
        { index: 0, rowsAffected: 1, row: { id: 1, label: 'one' } },
        { index: 1, rowsAffected: 1, row: { id: 2, label: 'two' } },
      ],
    });
    const { statements } = await live.internals.edits.preview(ref, [
      { op: 'update', key: { id: 1 }, set: { label: 'uno' } },
    ]);
    expect(statements[0]?.includes('RETURNING')).toBe(returning === 'full');
    const changed = await live.internals.edits.commit(ref, [
      { op: 'update', key: { id: 1 }, set: { label: 'uno' } },
      { op: 'delete', key: { id: 2 } },
    ]);
    expect(changed).toMatchObject({
      status: 'applied',
      results: [
        { index: 0, rowsAffected: 1, row: { id: 1, label: 'uno' } },
        { index: 1, rowsAffected: 1 },
      ],
    });
  });

  it('rolls everything back when a change fails', async () => {
    const live = await liveDatabase(target);
    cleanups.push(live.cleanup);
    const ref = await createItems(live, target.engine);
    await live.internals.edits.commit(ref, [{ op: 'insert', values: { id: 1, label: 'kept' } }]);
    await expect(
      live.internals.edits.commit(ref, [
        { op: 'update', key: { id: 1 }, set: { label: 'lost' } },
        { op: 'insert', values: { id: 1, label: 'duplicate' } },
      ]),
    ).rejects.toMatchObject({ data: { index: 1 } });
    const page = await live.internals.table.page(
      { ref, filters: null, sort: [], offset: 0, limit: 10 },
      { id: 'c1', windowId: 'a' },
    );
    expect(page.rows).toEqual([[1, 'kept']]);
  });
});
