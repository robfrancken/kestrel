import type { FilterGroup } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { windowA } from '../runtime/fakes';
import { createItems, liveDatabase, server, type Server } from './live';

// table.* against real servers: pages with filters and sort, exact counts and the key.

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const contains = (value: string): FilterGroup => ({
  type: 'group',
  id: 'g',
  enabled: true,
  op: 'and',
  items: [{ type: 'condition', id: 'c', enabled: true, column: 'label', operator: 'contains', value }],
});

describe.each([server('pg14'), server('mysql80'), server('mariadb118')])(
  'table pages on $label',
  (target: Server) => {
    it('pages with filters, sort, offset and columns; counts; resolves the key', async () => {
      const live = await liveDatabase(target);
      cleanups.push(live.cleanup);
      const ref = await createItems(live, target.engine);
      await live.internals.edits.commit(
        ref,
        ['apple', 'banana', 'cherry', 'Apricot', 'grape_50%'].map((label) => ({
          op: 'insert' as const,
          values: { label },
        })),
      );
      const page = await live.internals.table.page(
        {
          ref,
          filters: contains('ap'),
          sort: [{ column: 'label', direction: 'desc' }],
          offset: 0,
          limit: 10,
          columns: ['label'],
        },
        windowA,
      );
      expect(page.rows.map((r) => r[0]).sort()).toEqual(['Apricot', 'apple', 'grape_50%'].sort());
      expect(page.result).toMatchObject({ runId: null, complete: true, editable: { keyColumns: ['id'] } });
      // LIKE wildcards in the value are escaped.
      const percent = await live.internals.table.page(
        { ref, filters: contains('50%'), sort: [], offset: 0, limit: 10 },
        windowA,
      );
      expect(percent.rows.map((r) => r[1])).toEqual(['grape_50%']);
      const second = await live.internals.table.page(
        { ref, filters: null, sort: [{ column: 'id', direction: 'asc' }], offset: 1, limit: 2 },
        windowA,
      );
      expect(second.rows).toEqual([
        [2, 'banana'],
        [3, 'cherry'],
      ]);
      await expect(
        live.internals.table.count({ ref, filters: contains('an'), mode: 'exact' }),
      ).resolves.toEqual({
        count: 1,
        exact: true,
      });
      const estimate = await live.internals.table.count({ ref, filters: null, mode: 'estimate' });
      expect(estimate.count).toBeGreaterThanOrEqual(0);
      await expect(live.internals.table.key(ref)).resolves.toEqual({ keyColumns: ['id'], reason: null });
    });
  },
);
