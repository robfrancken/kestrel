import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { CellValue, ExportFormat, ExportSource } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import type { ResultStoreHandle } from '#core/runtime/results/store';
import { startExport } from '#core/transfer/export/export';
import { startRunSqlFile } from '#core/transfer/sql-file/run';
import { windowA } from '../runtime/fakes';
import { server, type Server } from './live';
import { liveTransfer } from './transfer-live';

// Binary values keep every byte from the real driver to results.cell and to every export (ROB-114): MySQL and
// Postgres used to hand the core only a 64-byte preview, so SQL exports of a longer value failed and CSV and JSON
// exports silently wrote its first 64 bytes. A 10 KB value covers every byte value, quotes and backslashes included.

const KB = 1024;
const blob = Buffer.from(Array.from({ length: 10 * KB }, (_, i) => (i * 7 + 3) % 256));
const empty = Buffer.alloc(0);
/** The rows of `blobs` and `blobs_copy`, ordered by id: the 10 KB value, NULL and an empty value. */
const expected: CellValue[][] = [
  [1, { $t: 'bytes', base64: blob.toString('base64') }],
  [2, null],
  [3, { $t: 'bytes', base64: '' }],
];

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe.each([server('pg18'), server('mysql84'), server('mariadb118')])(
  'binary values on $label',
  (target: Server) => {
    const postgres = target.engine === 'postgres';
    const literal = (bytes: Buffer) =>
      postgres ? `decode('${bytes.toString('hex')}', 'hex')` : `X'${bytes.toString('hex')}'`;
    const table = (name: string) =>
      `CREATE TABLE ${name} (id integer PRIMARY KEY, data ${postgres ? 'bytea' : 'BLOB'})`;

    it('keeps every byte in results.cell and in SQL, CSV and JSON exports', async () => {
      const t = await liveTransfer(target);
      cleanups.push(t.cleanup);
      await t.sql(
        table('blobs'),
        table('blobs_copy'),
        `INSERT INTO blobs VALUES (1, ${literal(blob)}), (2, NULL), (3, ${literal(empty)})`,
      );
      expect(await t.rows('SELECT id, data FROM blobs ORDER BY id')).toEqual(expected);

      // The grid gets a preview; results.cell and the store's memory accounting get the full value.
      const sort = [{ column: 'id', direction: 'asc' as const }];
      const page = await t.internals.table.page(
        { ref: t.ref('blobs'), filters: null, sort, offset: 0, limit: 10 },
        windowA,
      );
      expect(page.rows[0]?.[1]).toEqual({
        $t: 'binary',
        size: 10 * KB,
        hex: blob.subarray(0, 64).toString('hex'),
      });
      expect(t.runtime.results.cell(page.result.resultId, 0, 1)).toEqual(expected[0]?.[1]);
      expect(t.runtime.results.cell(page.result.resultId, 1, 1)).toBeNull();
      expect(t.runtime.results.cell(page.result.resultId, 2, 1)).toEqual(expected[2]?.[1]);
      expect((t.runtime.results as ResultStoreHandle).memoryBytes()).toBeGreaterThan(blob.length);

      const sources: [string, ExportSource][] = [
        ['table', { kind: 'table', ref: t.ref('blobs'), filters: null, sort }],
        ['result', { kind: 'result', resultId: page.result.resultId }],
      ];
      const exported = async (name: string, source: ExportSource, format: ExportFormat) => {
        const filePath = path.join(t.dir, `${name}.${format}`);
        const { jobId } = await startExport(
          t.services,
          { source, format, options: { sqlTableName: 'blobs_copy' }, filePath },
          windowA,
        );
        expect(await t.finished(jobId)).toMatchObject({ status: 'ok', error: null });
        return filePath;
      };

      for (const [name, source] of sources) {
        // SQL INSERTs replayed through the SQL file runner write back the same bytes.
        const sqlFile = await exported(name, source, 'sql');
        await t.sql('DELETE FROM blobs_copy');
        const replay = await startRunSqlFile(
          t.services,
          { connectionId: 'db', database: t.database, filePath: sqlFile, stopOnError: true },
          windowA,
        );
        if (!('jobId' in replay)) throw new Error('expected a job');
        expect(await t.finished(replay.jobId)).toMatchObject({ status: 'ok', error: null });
        expect(await t.rows('SELECT id, data FROM blobs_copy ORDER BY id')).toEqual(expected);

        const csv = readFileSync(await exported(name, source, 'csv'), 'utf8');
        expect(csv).toBe(`id,data\n1,\\x${blob.toString('hex')}\n2,\n3,\\x\n`);

        const json = readFileSync(await exported(name, source, 'json'), 'utf8');
        expect(JSON.parse(json)).toEqual([
          { id: 1, data: `\\x${blob.toString('hex')}` },
          { id: 2, data: null },
          { id: 3, data: '\\x' },
        ]);
      }
    }, 120_000);
  },
);
