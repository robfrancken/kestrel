import { expect } from 'vitest';

import { contract } from './_harness';

// savedQueries.* (spec 02 §5.17). Owner: WP 1.7.

contract('savedQueries', ({ test }) => {
  test('saves queries and folders, moves them, and deleting a folder moves its queries to its parent', async ({
    core,
  }) => {
    const top = await core.savedQueries.saveFolder({ folder: { name: 'Top', parentId: null, order: 0 } });
    const inner = await core.savedQueries.saveFolder({
      folder: { name: 'Inner', parentId: top.id, order: 0 },
    });
    const query = await core.savedQueries.save({
      query: { name: 'Q', sql: 'SELECT 1', folderId: inner.id, connectionId: null, order: 0 },
    });
    expect(query.createdAt).toBe(query.updatedAt);
    const updated = await core.savedQueries.save({ query: { ...query, sql: 'SELECT 2' } });
    expect(updated).toMatchObject({ id: query.id, sql: 'SELECT 2', createdAt: query.createdAt });
    await core.savedQueries.deleteFolder({ id: inner.id });
    let list = await core.savedQueries.list();
    expect(list.queries.find((q) => q.id === query.id)?.folderId).toBe(top.id);
    expect(list.folders.find((f) => f.id === inner.id)).toBeUndefined();
    await core.savedQueries.move({ items: [{ id: query.id, folderId: null, order: 9 }] });
    list = await core.savedQueries.list();
    expect(list.queries.find((q) => q.id === query.id)).toMatchObject({ folderId: null, order: 9 });
    await core.savedQueries.delete({ id: query.id });
    expect((await core.savedQueries.list()).queries.find((q) => q.id === query.id)).toBeUndefined();
  });

  test('answers NOT_FOUND for unknown ids', async ({ core }) => {
    await expect(core.savedQueries.delete({ id: 'no-such-query' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(core.savedQueries.deleteFolder({ id: 'no-such-folder' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
  test('saved query meta round-trips (WP 4.1 for 5.15)', async ({ core }) => {
    const meta = {
      chart: { type: 'bar' as const, x: 'day', series: [{ column: 'total', aggregate: 'sum' as const }] },
    };
    const query = await core.savedQueries.save({
      query: { name: 'Revenue', sql: 'SELECT 1', folderId: null, connectionId: null, order: 0, meta },
    });
    expect(query.meta).toEqual(meta);
    const { queries } = await core.savedQueries.list();
    expect(queries.find((q) => q.id === query.id)?.meta).toEqual(meta);
  });
  test('a save without meta keeps the stored meta, and meta: {} clears it (WP 5.15, K3)', async ({
    core,
  }) => {
    const chart = {
      type: 'line' as const,
      x: 'day',
      series: [{ column: 'total', aggregate: 'none' as const }],
    };
    const query = await core.savedQueries.save({
      query: {
        name: 'Daily',
        sql: 'SELECT 1',
        folderId: null,
        connectionId: null,
        order: 0,
        meta: { chart },
      },
    });
    const { id, name, folderId, connectionId, order } = query;
    const resaved = await core.savedQueries.save({
      query: { id, name, sql: 'SELECT 2', folderId, connectionId, order },
    });
    expect(resaved).toMatchObject({ sql: 'SELECT 2', meta: { chart } });
    expect((await core.savedQueries.list()).queries.find((q) => q.id === id)?.meta).toEqual({ chart });
    const cleared = await core.savedQueries.save({
      query: { id, name, sql: 'SELECT 2', folderId, connectionId, order, meta: {} },
    });
    expect(cleared.meta?.chart).toBeUndefined();
  });

  // WP 5.20 (2.47.0): every writer says so to every window, so sync's imports reach open lists too.
  test(
    'savedQueries.save broadcasts savedQueries.changed',
    async ({ core, openWindow }) => {
      const other = openWindow('w2');
      let heard = 0;
      other.on('savedQueries.changed', () => heard++);
      const query = await core.savedQueries.save({
        query: { name: 'Q', sql: 'SELECT 1', folderId: null, connectionId: null, order: 0 },
      });
      await expect.poll(() => heard).toBe(1);
      await core.savedQueries.delete({ id: query.id });
      await expect.poll(() => heard).toBe(2);
    },
    { mockOnly: '5.20' },
  );
});
