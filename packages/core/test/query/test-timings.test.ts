import { createFakeDialect, fakeSql } from '@suite/driver-api';
import { afterEach, describe, expect, it } from 'vitest';

import { disableQueryTimings, enableQueryTimings, queryTimings } from '../../src/runtime/query/test-timings';
import { setupQuery } from './setup';

// PERF-3's core timestamps (WP 3.3, 04 §6): when the first query.resultOpened went out and when the first rows came
// from the driver, per statement. Test builds only: core-entry enables them when SUITE_TEST=1.

const table = { schema: 'public', name: 'items' };
const selectAll = createFakeDialect('fake').select({
  ref: { connectionId: 'conn-1', database: 'postgres', schema: 'public', name: 'items', kind: 'table' },
  columns: null,
  filters: null,
  sort: [],
  limit: 1_000_000,
  offset: 0,
});

afterEach(() => disableQueryTimings());

describe('query timings', () => {
  it('are absent unless enabled', async () => {
    const { runToEnd } = await setupQuery();
    await runToEnd(fakeSql.generate(table, 10));
    expect(queryTimings()).toBeNull();
  });

  it('record resultOpened and the first rows of each statement, as wall-clock milliseconds', async () => {
    enableQueryTimings();
    const { runToEnd } = await setupQuery();
    const before = Date.now();
    await runToEnd(fakeSql.generate(table, 2500));
    const run = await runToEnd(selectAll);
    const after = Date.now();
    const timings = queryTimings() ?? [];
    const mine = timings.filter((timing) => timing.runId === run.runFinished.runId);
    expect(mine).toHaveLength(1);
    const [timing] = mine;
    expect(timing).toMatchObject({ statementIndex: 0 });
    // The result opens once its editability is known (WP 3.1), so the first batch can come before it; both times
    // are real, so the key lookup counts against PERF-3.
    expect(timing!.resultOpenedAt).toBeGreaterThanOrEqual(before - 1);
    expect(timing!.resultOpenedAt).toBeLessThanOrEqual(after + 1);
    expect(timing!.firstRowsAt).toBeGreaterThanOrEqual(before - 1);
    expect(timing!.firstRowsAt).toBeLessThanOrEqual(after + 1);
  });

  it('keep only the most recent statements', async () => {
    enableQueryTimings({ limit: 2 });
    const { runToEnd } = await setupQuery();
    for (let i = 0; i < 4; i++) await runToEnd(`SELECT ${i} AS n`);
    expect(queryTimings()).toHaveLength(2);
  });
});
