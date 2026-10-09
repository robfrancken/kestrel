import type { CoreClient } from '@suite/rpc';
import { expect } from 'vitest';

import { contract, nextEvent } from './_harness';

// results.* (spec 02 §5.11). Owner: WP 1.6. Results come from running a query, which on the core needs a live
// connection: the cases that need a result stay mock-only until the SQLite driver lands (WP 1.3) and are switched on
// at C1. packages/core/test/results/ and test/query/ cover them with FakeDriver meanwhile.

const RUNNER = '1.3';

/** Runs a query on the mock's SQLite fixture and returns its finished result. */
async function customers(core: CoreClient): Promise<string> {
  const { connections } = await core.connections.list();
  const sqlite = connections.find((c) => c.engine === 'sqlite');
  if (!sqlite) throw new Error('No SQLite connection to query');
  await core.connections.open({ id: sqlite.id });
  const opened = nextEvent(core, 'query.resultOpened');
  const finished = nextEvent(core, 'query.runFinished');
  await core.query.run({
    connectionId: sqlite.id,
    sessionKey: 'tab:contract',
    sql: 'SELECT * FROM customers LIMIT 3',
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

  test(
    'describes a result and serves bounded windows',
    async ({ core }) => {
      const resultId = await customers(core);
      const info = await core.results.info({ resultId });
      expect(info).toMatchObject({ resultId, rowCount: 3, complete: true });
      const { offset, rows } = await core.results.rows({ resultId, offset: 1, limit: 5 });
      expect(offset).toBe(1);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toHaveLength(info.columns.length);
    },
    { mockOnly: RUNNER },
  );

  test(
    'returns single cells and rejects cells outside the result',
    async ({ core }) => {
      const resultId = await customers(core);
      const { rows } = await core.results.rows({ resultId, offset: 0, limit: 1 });
      expect((await core.results.cell({ resultId, row: 0, column: 0 })).value).toEqual(rows[0]?.[0]);
      await expect(core.results.cell({ resultId, row: 3, column: 0 })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
    },
    { mockOnly: RUNNER },
  );

  test(
    'creates a sorted view with its own id',
    async ({ core }) => {
      const resultId = await customers(core);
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
    },
    { mockOnly: RUNNER },
  );

  test(
    'copies ranges with headers in each format',
    async ({ core }) => {
      const resultId = await customers(core);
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
    },
    { mockOnly: RUNNER },
  );

  test(
    'closes results',
    async ({ core }) => {
      const resultId = await customers(core);
      await core.results.close({ resultIds: [resultId] });
      await expect(core.results.info({ resultId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    },
    { mockOnly: RUNNER },
  );
});
