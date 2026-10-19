import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { ExportSource, ObjectRef } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import results from '#core/handlers/results';
import { startExport } from '#core/transfer/export/export';
import { windowA } from '../runtime/fakes';
import { server, type Server } from './live';
import { liveTransfer } from './transfer-live';

// ROB-112: a SQL export leaves generated columns (virtual or stored) out of its INSERTs, which every engine refuses a
// value for (MySQL's ERROR 3105), and a result's rows are exported whole, never as the previews its grid shows for
// text over 256 KB. An aliased query result writes each column into the table column it was read from, as the
// drivers report it, in the export and in Copy as SQL INSERT. Each file is replayed line by line on the same table,
// emptied first, and must give back every row.

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

type Transfer = Awaited<ReturnType<typeof liveTransfer>>;

/** A note over the 256 KB preview threshold: 1 MB in UTF-8. */
const BIG = 'é'.repeat(512 * 1024);

/** `sizes`, with a virtual and a stored generated column where the server has both. */
function createSizes(target: Server): string {
  const columns =
    target.engine === 'postgres'
      ? [
          `area INT GENERATED ALWAYS AS (w * w) ${target.label === 'pg14' ? 'STORED' : 'VIRTUAL'}`,
          "label TEXT GENERATED ALWAYS AS ('w' || w) STORED",
          'note TEXT',
        ]
      : ['area INT AS (w * w) VIRTUAL', "label VARCHAR(20) AS (concat('w', w)) STORED", 'note LONGTEXT'];
  return `CREATE TABLE sizes (id INT PRIMARY KEY, w INT NOT NULL, ${columns.join(', ')})`;
}

/** The SQL export of `source`, one INSERT per row, as lines. */
async function exportLines(t: Transfer, source: ExportSource): Promise<string[]> {
  const filePath = path.join(t.dir, 'out.sql');
  const { jobId } = await startExport(
    t.services,
    { source, format: 'sql', options: { sqlRowsPerInsert: 1 }, filePath },
    windowA,
  );
  expect(await t.finished(jobId)).toMatchObject({ status: 'ok' });
  return readFileSync(filePath, 'utf8')
    .split('\n')
    .filter((line) => line !== '');
}

/** Copy as SQL INSERT of every row and column of `resultId`, into `table`, as lines. */
async function copyLines(t: Transfer, resultId: string, table: string): Promise<string[]> {
  const copy = results['results.copy'];
  if (!copy) throw new Error('no results.copy handler');
  const { rowCount, columns } = t.services.results.info(resultId);
  const { text } = await copy(
    {
      resultId,
      ranges: [{ rowStart: 0, rowEnd: rowCount, colStart: 0, colEnd: columns.length }],
      format: 'sqlInsert',
      includeHeaders: false,
      tableName: table,
    },
    { services: t.services, signal: new AbortController().signal, origin: windowA },
  );
  return text.split('\n');
}

/** Empties `table`, runs each line as one statement, and expects `read` to give `rows` again. */
async function replay(
  t: Transfer,
  table: string,
  lines: string[],
  read: () => Promise<unknown[][]>,
  rows: unknown[][],
): Promise<void> {
  await t.sql(`DELETE FROM ${table}`);
  await t.sql(...lines);
  expect(await read()).toEqual(rows);
}

describe.each([server('pg14'), server('pg18'), server('mysql84'), server('mariadb118')])(
  'SQL exports on $label',
  (target: Server) => {
    async function sizes(): Promise<{ t: Transfer; read: () => Promise<unknown[][]>; stored: unknown[][] }> {
      const t = await liveTransfer(target);
      cleanups.push(t.cleanup);
      await t.sql(createSizes(target));
      await t.sql(`INSERT INTO sizes (id, w, note) VALUES (1, 2, 'a'), (2, 3, NULL), (3, 4, '${BIG}')`);
      const read = () => t.rows('SELECT id, w, area, label, note FROM sizes ORDER BY id');
      const stored = await read();
      expect(stored.map((row) => row.slice(0, 4))).toEqual([
        [1, 2, 4, 'w2'],
        [2, 3, 9, 'w3'],
        [3, 4, 16, 'w4'],
      ]);
      expect(stored[2]?.[4]).toBe(BIG);
      return { t, read, stored };
    }

    const sort = [{ column: 'id', direction: 'asc' as const }];

    it.each(['table', 'table page'] as const)(
      'leave generated columns out of a %s and replay to the same rows',
      async (kind) => {
        const { t, read, stored } = await sizes();
        const ref = t.ref('sizes');
        let source: ExportSource = { kind: 'table', ref, filters: null, sort };
        if (kind === 'table page') {
          const page = await t.internals.table.page(
            { ref, filters: null, sort, offset: 0, limit: 100 },
            windowA,
          );
          expect(page.result.editable).toMatchObject({ table: { name: 'sizes' } });
          source = { kind: 'result', resultId: page.result.resultId };
        }
        const lines = await exportLines(t, source);
        const inserts = lines.filter((line) => line.startsWith('INSERT'));
        expect(inserts).toHaveLength(3);
        for (const insert of inserts) expect(insert).not.toMatch(/area|label/);
        await replay(t, 'sizes', lines, read, stored);
      },
    );

    it('write the columns of an aliased query result into the columns they were read from', async () => {
      const { t, read, stored } = await sizes();
      // `w` is read under the generated column's name and `area` under w's: deciding by name would write the
      // squares into w.
      const result = await t.queryResult('SELECT id, area AS w, w AS area, note FROM sizes ORDER BY id');
      expect(result.editable).toMatchObject({ table: { name: 'sizes' } });
      for (const lines of [
        await exportLines(t, { kind: 'result', resultId: result.resultId }),
        await copyLines(t, result.resultId, 'sizes'),
      ]) {
        const inserts = lines.filter((line) => line.startsWith('INSERT'));
        expect(inserts).toHaveLength(3);
        for (const insert of inserts) expect(insert).not.toMatch(/area|label/);
        await replay(t, 'sizes', lines, read, stored);
      }
    });

    it.runIf(target.engine === 'postgres')(
      'leave the generated columns of a partition out of its INSERTs',
      async () => {
        const t = await liveTransfer(target);
        cleanups.push(t.cleanup);
        await t.sql(
          'CREATE TABLE parts (id INT, w INT NOT NULL, area INT GENERATED ALWAYS AS (w * w) STORED, ' +
            'PRIMARY KEY (id)) PARTITION BY RANGE (id)',
          'CREATE TABLE parts_low PARTITION OF parts FOR VALUES FROM (0) TO (100)',
          'INSERT INTO parts (id, w) VALUES (1, 2), (2, 3)',
        );
        const read = () => t.rows('SELECT id, w, area FROM parts_low ORDER BY id');
        const stored = await read();
        expect(stored).toEqual([
          [1, 2, 4],
          [2, 3, 9],
        ]);
        const ref: ObjectRef = { ...t.ref('parts_low'), kind: 'partition' };
        const lines = await exportLines(t, { kind: 'table', ref, filters: null, sort });
        expect(lines).toHaveLength(2);
        for (const line of lines) expect(line).not.toMatch(/area/);
        await replay(t, 'parts_low', lines, read, stored);
      },
    );
  },
);
