import type { CoreClient } from '@suite/rpc';
import { expect } from 'vitest';

import { contract, nextEvent, type TargetName } from './_harness';
import { withItems } from './_harness/live';

// results.* (spec 02 §5.11). Owner: WP 1.6. Results come from running a query on a SQLite connection: the mock's
// fixture `customers` table, or on the core a table the case creates through the API.

/** Runs a query returning three rows of at least two columns and returns its finished result. */
async function customers(core: CoreClient, target: TargetName): Promise<string> {
  const { connectionId, ref } = await withItems(core, target, 3);
  const sql = target === 'mock' ? 'SELECT * FROM customers LIMIT 3' : `SELECT * FROM ${ref.name} LIMIT 3`;
  const opened = nextEvent(core, 'query.resultOpened');
  const finished = nextEvent(core, 'query.runFinished');
  await core.query.run({
    connectionId,
    sessionKey: 'tab:contract',
    sql,
    sqlOffset: 0,
  });
  const { result } = await opened;
  await finished;
  return result.resultId;
}

contract('results', ({ test }) => {
  test('answers NOT_FOUND for a result that does not exist', async ({ core }) => {
    const resultId = 'no-such-result';
    const notFound = { code: 'NOT_FOUND' };
    await expect(core.results.info({ resultId })).rejects.toMatchObject(notFound);
    await expect(core.results.rows({ resultId, offset: 0, limit: 10 })).rejects.toMatchObject(notFound);
    await expect(core.results.cell({ resultId, row: 0, column: 0 })).rejects.toMatchObject(notFound);
    await expect(core.results.view({ resultId, sort: [], filterText: null })).rejects.toMatchObject(notFound);
    await expect(
      core.results.copy({ resultId, ranges: [], format: 'tsv', includeHeaders: false }),
    ).rejects.toMatchObject(notFound);
  });

  test('closing unknown results is not an error', async ({ core }) => {
    await expect(core.results.close({ resultIds: ['no-such-result'] })).resolves.toBeFalsy();
  });

  test('rejects windows over 5,000 rows as invalid params', async ({ core }) => {
    await expect(core.results.rows({ resultId: 'r', offset: 0, limit: 5001 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  test('describes a result and serves bounded windows', async ({ core, target }) => {
    const resultId = await customers(core, target);
    const info = await core.results.info({ resultId });
    expect(info).toMatchObject({ resultId, rowCount: 3, complete: true });
    const { offset, rows } = await core.results.rows({ resultId, offset: 1, limit: 5 });
    expect(offset).toBe(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveLength(info.columns.length);
  });

  test('returns single cells and rejects cells outside the result', async ({ core, target }) => {
    const resultId = await customers(core, target);
    const { rows } = await core.results.rows({ resultId, offset: 0, limit: 1 });
    expect((await core.results.cell({ resultId, row: 0, column: 0 })).value).toEqual(rows[0]?.[0]);
    await expect(core.results.cell({ resultId, row: 3, column: 0 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  test('creates a sorted view with its own id', async ({ core, target }) => {
    const resultId = await customers(core, target);
    const { columns } = await core.results.info({ resultId });
    const first = columns[0]?.name ?? '';
    const view = await core.results.view({
      resultId,
      sort: [{ column: first, direction: 'desc' }],
      filterText: null,
    });
    expect(view.resultId).not.toBe(resultId);
    expect(view).toMatchObject({ rowCount: 3, complete: true });
    const source = (await core.results.rows({ resultId, offset: 0, limit: 3 })).rows;
    const sorted = (await core.results.rows({ resultId: view.resultId, offset: 0, limit: 3 })).rows;
    expect(sorted.map((r) => r[0])).toEqual(source.map((r) => r[0]).reverse());
  });

  test('copies ranges with headers in each format', async ({ core, target }) => {
    const resultId = await customers(core, target);
    const { columns } = await core.results.info({ resultId });
    const ranges = [{ rowStart: 0, rowEnd: 2, colStart: 0, colEnd: 2 }];
    const names = columns.slice(0, 2).map((c) => c.name);
    const tsv = await core.results.copy({ resultId, ranges, format: 'tsv', includeHeaders: true });
    expect(tsv.text.split('\n')).toHaveLength(3);
    expect(tsv.text.split('\n')[0]).toBe(names.join('\t'));
    const json = await core.results.copy({ resultId, ranges, format: 'json', includeHeaders: true });
    expect(Object.keys((JSON.parse(json.text) as object[])[0] ?? {})).toEqual(names);
    const sql = await core.results.copy({
      resultId,
      ranges,
      format: 'sqlInsert',
      includeHeaders: false,
      tableName: 't',
    });
    expect(sql.text.split('\n')).toHaveLength(2);
    expect(sql.text).toMatch(/^INSERT INTO /);
  });

  test('closes results', async ({ core, target }) => {
    const resultId = await customers(core, target);
    await core.results.close({ resultIds: [resultId] });
    await expect(core.results.info({ resultId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
