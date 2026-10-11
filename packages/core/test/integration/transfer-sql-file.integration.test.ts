import { createWriteStream, statSync } from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';

import type { EventPayload } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { startRunSqlFile } from '../../src/transfer/sql-file/run';
import { windowA } from '../runtime/fakes';
import { server, type Server } from './live';
import { liveTransfer } from './transfer-live';

// A 200 MB generated dump runs with bounded memory and correct progress (WP 2.5 acceptance criterion 4), with
// DELIMITER blocks on MySQL and MariaDB.

const TARGET_BYTES = 200 * 1024 * 1024;
/** Rows per INSERT and payload per row: ~100 KB statements, ~2,000 of them. */
const ROWS = 100;
const PAYLOAD = 'x'.repeat(1000);

v8.setFlagsFromString('--expose-gc');
/** A collection on demand, so the heap measured is what is retained, not garbage waiting for the collector. */
const gc = vm.runInNewContext('gc') as () => void;

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** Writes the dump; returns the number of rows it inserts. */
async function writeDump(file: string, engine: Server['engine']): Promise<number> {
  const out = createWriteStream(file);
  const write = (text: string) =>
    new Promise<void>((resolve) => (out.write(text) ? resolve() : out.once('drain', () => resolve())));
  await write('CREATE TABLE dump_rows (n integer primary key, s text);\n');
  if (engine !== 'postgres')
    await write(
      'DELIMITER $$\nCREATE PROCEDURE dump_proc() BEGIN SELECT 1; SELECT COUNT(*) FROM dump_rows; END$$\nDELIMITER ;\n',
    );
  let n = 0;
  let bytes = 0;
  while (bytes < TARGET_BYTES) {
    const values: string[] = [];
    for (let i = 0; i < ROWS; i++) values.push(`(${++n}, '${PAYLOAD}')`);
    const statement = `INSERT INTO dump_rows (n, s) VALUES ${values.join(',')};\n`;
    bytes += statement.length;
    await write(statement);
  }
  await new Promise<void>((resolve) => out.end(resolve));
  return n;
}

describe.each([server('pg14'), server('mysql80')])('a 200 MB SQL file on $label', (target) => {
  it('runs with bounded memory and progress up to the file size', async () => {
    const t = await liveTransfer(target);
    cleanups.push(t.cleanup);
    const file = path.join(t.dir, 'dump.sql');
    const rows = await writeDump(file, target.engine);
    const size = statSync(file).size;
    expect(size).toBeGreaterThanOrEqual(TARGET_BYTES);

    // The test's event recorder keeps every console.entry, each holding its whole statement; the app sends them to
    // the window and keeps none. They are dropped before each measurement.
    const retainedHeap = (): number => {
      const sent = t.events.sent;
      for (let i = sent.length - 1; i >= 0; i--) if (sent[i]?.event === 'console.entry') sent.splice(i, 1);
      gc();
      return process.memoryUsage().heapUsed;
    };
    const baseline = retainedHeap();
    let peak = baseline;
    const sampler = setInterval(() => (peak = Math.max(peak, retainedHeap())), 1000);
    try {
      const started = await startRunSqlFile(
        t.services,
        { connectionId: 'db', database: t.database, filePath: file, stopOnError: true },
        windowA,
      );
      if (!('jobId' in started)) throw new Error('expected a job');
      const done = await t.finished(started.jobId, 1_500_000);
      expect(done).toMatchObject({ status: 'ok', error: null });
      const progress = t.events
        .of('job.progress')
        .map((e) => e.payload as EventPayload<'job.progress'>)
        .filter((p) => p.jobId === started.jobId);
      expect(progress.at(-1)).toMatchObject({ processed: size, total: size, unit: 'bytes' });
      const processed = progress.map((p) => p.processed);
      expect(processed).toEqual([...processed].sort((a, b) => a - b));
    } finally {
      clearInterval(sampler);
    }
    // The file is never held whole: the retained heap grows by far less than its 200 MB.
    expect(peak - baseline).toBeLessThan(50 * 1024 * 1024);
    expect(await t.rows('SELECT COUNT(*) FROM dump_rows')).toEqual([[rows]]);
    if (target.engine !== 'postgres')
      expect(
        await t.rows(
          `SELECT COUNT(*) FROM information_schema.routines WHERE routine_schema = '${t.database}' AND routine_name = 'dump_proc'`,
        ),
      ).toEqual([[1]]);
  }, 1_800_000);
});
