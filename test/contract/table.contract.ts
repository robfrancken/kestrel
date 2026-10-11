import { expect } from 'vitest';

import { contract } from './_harness';
import { withItems } from './_harness/live';

// table.* (spec 02 §5.12). Owner: WP 1.6. Cases run on a SQLite table each case creates through the API.

const page = { filters: null, sort: [], offset: 0, limit: 100 };

contract('table', ({ test }) => {
  test('answers NOT_FOUND for a connection that is not open', async ({ core }) => {
    const ref = {
      connectionId: 'no-such-connection',
      database: null,
      schema: null,
      name: 't',
      kind: 'table' as const,
    };
    await expect(core.table.page({ ref, ...page })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(core.table.count({ ref, filters: null, mode: 'exact' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(core.table.key({ ref })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  test('pages a table: the first window, the exact SQL, an editable result with no run', async ({
    core,
    target,
  }) => {
    const { ref } = await withItems(core, target, 5);
    const result = await core.table.page({
      ref,
      ...page,
      sort: [{ column: 'id', direction: 'desc' }],
      limit: 2,
    });
    expect(result.result).toMatchObject({
      runId: null,
      statementIndex: null,
      rowCount: 2,
      complete: true,
      editable: { keyColumns: ['id'] },
      notEditableReason: null,
    });
    expect(result.result.columns.map((c) => c.name)).toEqual(['id', 'label']);
    expect(result.rows).toEqual([
      [5, 'item 5'],
      [4, 'item 4'],
    ]);
    expect(result.sql).toMatch(/^SELECT /);
    const sql = await core.table.sql({ ref, ...page, sort: [{ column: 'id', direction: 'desc' }], limit: 2 });
    expect(sql.sql).toBe(result.sql);
    const rows = await core.results.rows({ resultId: result.result.resultId, offset: 1, limit: 10 });
    expect(rows.rows).toEqual([[4, 'item 4']]);
  });

  test('filters and picks columns', async ({ core, target }) => {
    const { ref } = await withItems(core, target, 5);
    const filters = {
      type: 'group' as const,
      id: 'g',
      enabled: true,
      op: 'and' as const,
      items: [
        {
          type: 'condition' as const,
          id: 'c',
          enabled: true,
          column: 'label',
          operator: 'eq' as const,
          value: 'item 3',
        },
      ],
    };
    const result = await core.table.page({ ref, ...page, filters, columns: ['label'] });
    expect(result.rows).toEqual([['item 3']]);
    await expect(core.table.count({ ref, filters, mode: 'exact' })).resolves.toEqual({
      count: 1,
      exact: true,
    });
  });

  test('counts exactly and estimates', async ({ core, target }) => {
    const { ref } = await withItems(core, target, 4);
    await expect(core.table.count({ ref, filters: null, mode: 'exact' })).resolves.toEqual({
      count: 4,
      exact: true,
    });
    const estimate = await core.table.count({ ref, filters: null, mode: 'estimate' });
    expect(typeof estimate.count).toBe('number');
  });

  test('resolves the key', async ({ core, target }) => {
    const { ref } = await withItems(core, target, 0);
    await expect(core.table.key({ ref })).resolves.toEqual({ keyColumns: ['id'], reason: null });
  });

  test('rejects a table that does not exist', async ({ core, target }) => {
    const { ref } = await withItems(core, target, 0);
    // The core passes on the database's error (QUERY_ERROR); the mock answers NOT_FOUND.
    const failure = await core.table
      .page({ ref: { ...ref, name: 'no_such_table' }, ...page })
      .catch((e: unknown) => e);
    expect(failure).toMatchObject({ code: target === 'core' ? 'QUERY_ERROR' : 'NOT_FOUND' });
  });
});
