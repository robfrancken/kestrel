import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { ExportSource } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { startExport } from '#core/transfer/export/export';
import { windowA } from '../runtime/fakes';
import { server, type Server } from './live';
import { liveTransfer } from './transfer-live';

// ROB-112: a SQL export leaves generated columns (virtual or stored) out of its INSERTs, which every engine refuses a
// value for (MySQL's ERROR 3105), and a result's rows are exported whole, never as the previews its grid shows for
// text over 256 KB. The file is replayed line by line on the same table, emptied first, and must give back every row.

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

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

describe.each([server('pg14'), server('pg18'), server('mysql84'), server('mariadb118')])(
  'SQL exports on $label',
  (target: Server) => {
    it.each(['table', 'result'] as const)(
      'leave generated columns out and replay to the same rows, exported from a %s',
      async (kind) => {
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

        const ref = t.ref('sizes');
        const sort = [{ column: 'id', direction: 'asc' as const }];
        let source: ExportSource = { kind: 'table', ref, filters: null, sort };
        if (kind === 'result') {
          const page = await t.internals.table.page(
            { ref, filters: null, sort, offset: 0, limit: 100 },
            windowA,
          );
          expect(page.result.editable).toMatchObject({ table: { name: 'sizes' } });
          source = { kind: 'result', resultId: page.result.resultId };
        }
        const filePath = path.join(t.dir, 'sizes.sql');
        const { jobId } = await startExport(
          t.services,
          { source, format: 'sql', options: { sqlRowsPerInsert: 1 }, filePath },
          windowA,
        );
        expect(await t.finished(jobId)).toMatchObject({ status: 'ok' });
        const lines = readFileSync(filePath, 'utf8')
          .split('\n')
          .filter((line) => line !== '');
        const inserts = lines.filter((line) => line.startsWith('INSERT'));
        expect(inserts).toHaveLength(3);
        for (const insert of inserts) expect(insert).not.toMatch(/area|label/);

        await t.sql('DELETE FROM sizes');
        await t.sql(...lines);
        expect(await read()).toEqual(stored);
      },
    );
  },
);
