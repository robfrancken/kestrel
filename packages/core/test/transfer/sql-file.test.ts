import { appendFileSync, existsSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';

import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';

import { startRunSqlFile } from '#core/transfer/sql-file/run';
import { SUMMARY_SQL_CHARS, summarizeSqlFile } from '#core/transfer/sql-file/summary';
import { setupTransfer } from './setup';

// Running SQL files (WP 2.5 item 4, acceptance criteria 4 and 7): the bound confirmation, sequential execution on
// the job session, stopOnError, progress and the error summary.

function count(dbFile: string, table: string): number {
  const db = new Database(dbFile, { readonly: true });
  try {
    return (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
  } finally {
    db.close();
  }
}

/** The one value of column `s` in table `t`. */
function valueOf(dbFile: string): unknown {
  const db = new Database(dbFile, { readonly: true });
  try {
    return (db.prepare('SELECT s FROM t').get() as { s: unknown }).s;
  } finally {
    db.close();
  }
}

/** The error a read stops with at a byte that isn't UTF-8 (hunt 8 F5). */
const notUtf8 = (line: number) => ({
  code: 'INVALID_INPUT',
  message: `Line ${line} isn't valid UTF-8. SQL files must be UTF-8: save the file as UTF-8 and try again.`,
});

const params = (filePath: string, extra: { stopOnError?: boolean; confirmationToken?: string } = {}) => ({
  connectionId: 'conn-1',
  database: null,
  filePath,
  stopOnError: extra.stopOnError ?? true,
  ...(extra.confirmationToken === undefined ? {} : { confirmationToken: extra.confirmationToken }),
});

describe('summarizeSqlFile', () => {
  it('summarizes the first 1,000 statements with kinds, destructive reasons and offsets, plus the size', async () => {
    const { dir } = setupTransfer();
    const file = path.join(dir, 'dump.sql');
    const lines = ['DROP TABLE IF EXISTS t;', 'CREATE TABLE t (n int);'];
    for (let i = 0; i < 1500; i++) lines.push(`INSERT INTO t VALUES (${i});`);
    writeFileSync(file, lines.join('\n'));
    const summary = await summarizeSqlFile(file, 'sqlite');
    expect(summary.statements).toHaveLength(1000);
    expect(summary.complete).toBe(false);
    expect(summary.size).toBe(Buffer.byteLength(lines.join('\n')));
    expect(summary.statements[0]).toMatchObject({
      index: 0,
      sql: 'DROP TABLE IF EXISTS t',
      start: 0,
      classification: { kind: 'ddl', destructive: true, reasons: ['drop'] },
    });
    expect(summary.statements[2]).toMatchObject({
      index: 2,
      sql: 'INSERT INTO t VALUES (0)',
      classification: { kind: 'write' },
    });
  });

  it('shortens long statements in the summary, classifying the whole statement', async () => {
    const { dir } = setupTransfer();
    const file = path.join(dir, 'long.sql');
    const long = `UPDATE t SET s = '${'x'.repeat(50_000)}'`;
    writeFileSync(file, `${long};\nSELECT 1;`);
    const summary = await summarizeSqlFile(file, 'sqlite');
    const [first, second] = summary.statements;
    expect(first?.sql.length).toBeLessThanOrEqual(SUMMARY_SQL_CHARS + 1);
    expect(first?.sql.endsWith('…')).toBe(true);
    expect(first?.sql.startsWith("UPDATE t SET s = 'xxx")).toBe(true);
    // No WHERE anywhere in the statement: destructive, though the shown text is cut short.
    expect(first?.classification).toMatchObject({ kind: 'write', destructive: true });
    expect(first?.end).toBe(long.length);
    expect(second?.sql).toBe('SELECT 1');
  });

  it('keeps no long statement alive through its shortened text', async () => {
    v8.setFlagsFromString('--expose-gc');
    const gc = vm.runInNewContext('gc') as () => void;
    const { dir } = setupTransfer();
    const file = path.join(dir, 'big.sql');
    const statement = `INSERT INTO t VALUES ('${'y'.repeat(100_000)}');\n`;
    writeFileSync(file, statement.repeat(300));
    gc();
    const before = process.memoryUsage().heapUsed;
    const summary = await summarizeSqlFile(file, 'sqlite');
    gc();
    const retained = process.memoryUsage().heapUsed - before;
    expect(summary.statements).toHaveLength(300);
    // 300 shortened texts are ~600 KB; holding the 30 MB of statements behind them would show.
    expect(retained).toBeLessThan(5 * 1024 * 1024);
  });

  // Hunt 8 F5: text that isn't valid UTF-8 is never replaced with U+FFFD in a file that runs.
  it('stops at a byte that is not UTF-8, naming its line and never the file text', async () => {
    const { dir } = setupTransfer();
    const file = path.join(dir, 'latin1.sql');
    writeFileSync(file, Buffer.from("SELECT 1;\nINSERT INTO t VALUES ('caf\xe9');\n", 'latin1'));
    await expect(summarizeSqlFile(file, 'sqlite')).rejects.toMatchObject(notUtf8(2));
  });

  it('with replaceInvalid, shows a byte that is not UTF-8 as U+FFFD, for a restore tool that runs the bytes', async () => {
    const { dir } = setupTransfer();
    const file = path.join(dir, 'latin1.sql');
    writeFileSync(file, Buffer.from("INSERT INTO t VALUES ('caf\xe9');", 'latin1'));
    const summary = await summarizeSqlFile(file, 'sqlite', { replaceInvalid: true });
    expect(summary.statements.map((s) => s.sql)).toEqual(["INSERT INTO t VALUES ('caf\ufffd')"]);
  });

  it('reads a small file whole', async () => {
    const { dir } = setupTransfer();
    const file = path.join(dir, 'small.sql');
    writeFileSync(file, 'SELECT 1; SELECT 2');
    const summary = await summarizeSqlFile(file, 'sqlite');
    expect(summary).toMatchObject({ complete: true, size: 18 });
    expect(summary.statements.map((s) => s.sql)).toEqual(['SELECT 1', 'SELECT 2']);
  });
});

describe('startRunSqlFile', () => {
  it('runs every statement in order on the job session, with progress in bytes and statements', async () => {
    const t = setupTransfer();
    const file = path.join(t.dir, 'run.sql');
    const lines = ['CREATE TABLE t (n int);'];
    for (let i = 0; i < 50; i++) lines.push(`INSERT INTO t VALUES (${i});`);
    writeFileSync(file, lines.join('\n'));
    const progress: { processed: number; total: number | null; unit: string; message?: string }[] = [];
    t.client.on('job.progress', (p) => progress.push(p));
    const started = await startRunSqlFile(t.core.services, params(file), t.origin);
    if (!('jobId' in started)) throw new Error('expected a job');
    const done = await t.finished(started.jobId);
    expect(done).toMatchObject({ status: 'ok', error: null });
    expect(done.summary).toContain('51 statements');
    expect(count(t.dbFile, 't')).toBe(50);
    const size = Buffer.byteLength(lines.join('\n'));
    expect(t.core.services.jobs.list()[0]).toMatchObject({ processed: size, total: size, unit: 'bytes' });
    await vi.waitFor(() => expect(progress.at(-1)).toMatchObject({ processed: size, unit: 'bytes' }));
    expect(progress.at(-1)?.message).toContain('51 statements');
  });

  it('asks for confirmation on production and binds the token to the file', async () => {
    const t = setupTransfer({ init: 'CREATE TABLE t (n int);', config: { environment: 'production' } });
    const file = path.join(t.dir, 'run.sql');
    writeFileSync(file, 'INSERT INTO t VALUES (1);');
    const first = await startRunSqlFile(t.core.services, params(file), t.origin);
    if (!('status' in first)) throw new Error('expected a confirmation');
    expect(first.statements.map((s) => s.sql)).toEqual(['INSERT INTO t VALUES (1)']);

    // Changing the file (size and mtime) voids the token.
    appendFileSync(file, '\nINSERT INTO t VALUES (2);');
    await expect(
      startRunSqlFile(t.core.services, params(file, { confirmationToken: first.token }), t.origin),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });

    // Same size, new modification time: also void.
    const second = await startRunSqlFile(t.core.services, params(file), t.origin);
    if (!('status' in second)) throw new Error('expected a confirmation');
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    await expect(
      startRunSqlFile(t.core.services, params(file, { confirmationToken: second.token }), t.origin),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });

    const third = await startRunSqlFile(t.core.services, params(file), t.origin);
    if (!('status' in third)) throw new Error('expected a confirmation');
    const run = await startRunSqlFile(
      t.core.services,
      params(file, { confirmationToken: third.token }),
      t.origin,
    );
    if (!('jobId' in run)) throw new Error('expected a job');
    expect((await t.finished(run.jobId)).status).toBe('ok');
    expect(count(t.dbFile, 't')).toBe(2);
  });

  it('runs a file of reads without asking on production', async () => {
    const t = setupTransfer({ config: { environment: 'production' } });
    const file = path.join(t.dir, 'reads.sql');
    writeFileSync(file, 'SELECT 1; SELECT 2;');
    const started = await startRunSqlFile(t.core.services, params(file), t.origin);
    expect('jobId' in started).toBe(true);
  });

  it('is rejected at the readOnly level', async () => {
    const t = setupTransfer({ init: 'CREATE TABLE t (n int);', config: { safeMode: 'readOnly' } });
    const file = path.join(t.dir, 'run.sql');
    writeFileSync(file, 'INSERT INTO t VALUES (1);');
    await expect(startRunSqlFile(t.core.services, params(file), t.origin)).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
  });

  it('at readOnly, still refuses a write past the summarized first 1,000 statements', async () => {
    const t = setupTransfer({ init: 'CREATE TABLE t (n int);', config: { safeMode: 'readOnly' } });
    const file = path.join(t.dir, 'run.sql');
    writeFileSync(file, `${'SELECT 1;\n'.repeat(1001)}INSERT INTO t VALUES (1);`);
    const started = await startRunSqlFile(t.core.services, params(file), t.origin);
    if (!('jobId' in started)) throw new Error('expected a job');
    expect(await t.finished(started.jobId)).toMatchObject({
      status: 'error',
      error: { code: 'READ_ONLY_VIOLATION' },
    });
    expect(count(t.dbFile, 't')).toBe(0);
  });

  it('refuses SQLite ATTACH and VACUUM INTO at level off, past the summary and past its shortened text too', async () => {
    const t = setupTransfer({ config: { safeMode: 'off' } });
    const refused = {
      code: 'UNSUPPORTED',
      message:
        "SQLite ATTACH and VACUUM INTO aren't allowed: they open or write files outside the connection.",
    };
    const first = path.join(t.dir, 'first.sql');
    writeFileSync(first, `ATTACH '${path.join(t.dir, 'first.db')}' AS x;`);
    await expect(startRunSqlFile(t.core.services, params(first), t.origin)).rejects.toMatchObject(refused);
    const files: [string, string, number][] = [
      ['late.sql', `${'SELECT 1;\n'.repeat(1001)}VACUUM INTO '${path.join(t.dir, 'late.db')}';`, 1002],
      // The summary shows the first 2,000 characters, so the gate sees only `VACUUM /* xxx…`.
      ['long.sql', `VACUUM /* ${'x'.repeat(SUMMARY_SQL_CHARS)} */ INTO '${path.join(t.dir, 'long.db')}';`, 1],
    ];
    for (const [name, sql, line] of files) {
      const file = path.join(t.dir, name);
      writeFileSync(file, sql);
      const started = await startRunSqlFile(t.core.services, params(file, { stopOnError: false }), t.origin);
      if (!('jobId' in started)) throw new Error('expected a job');
      expect(await t.finished(started.jobId)).toMatchObject({
        status: 'error',
        error: { ...refused, message: `Line ${line}: ${refused.message}` },
      });
    }
    expect(existsSync(path.join(t.dir, 'long.db'))).toBe(false);
    expect(existsSync(path.join(t.dir, 'first.db'))).toBe(false);
    expect(existsSync(path.join(t.dir, 'late.db'))).toBe(false);
  });

  it('a file longer than the summary confirms as destructive, so a DROP past statement 1,000 is not waved through', async () => {
    const t = setupTransfer({ init: 'CREATE TABLE t (n int);' });
    const file = path.join(t.dir, 'seed.sql');
    writeFileSync(file, `${'INSERT INTO t VALUES (1);\n'.repeat(1000)}DROP TABLE t;`);
    // Development defaults to confirmDestructive: the first 1,000 statements alone would be allowed.
    const first = await startRunSqlFile(t.core.services, params(file), t.origin);
    if (!('status' in first)) throw new Error('expected a confirmation');
    expect(first.statements).toHaveLength(1001);
    expect(first.statements.at(-1)).toMatchObject({
      sql: expect.stringContaining('not shown') as string,
      classification: { destructive: true },
    });
  });

  it('on production, a file longer than the summary needs the typed name', async () => {
    const t = setupTransfer({ init: 'CREATE TABLE t (n int);', config: { environment: 'production' } });
    const file = path.join(t.dir, 'seed.sql');
    writeFileSync(file, `${'INSERT INTO t VALUES (1);\n'.repeat(1000)}DROP TABLE t;`);
    const first = await startRunSqlFile(t.core.services, params(file), t.origin);
    if (!('status' in first)) throw new Error('expected a confirmation');
    expect(first.requireTypedName).toBe(true);
  });

  it('stopOnError stops at the first error', async () => {
    const t = setupTransfer({ init: 'CREATE TABLE t (n int);' });
    const file = path.join(t.dir, 'run.sql');
    writeFileSync(
      file,
      'INSERT INTO t VALUES (1);\nINSERT INTO missing VALUES (1);\nINSERT INTO t VALUES (2);',
    );
    const started = await startRunSqlFile(t.core.services, params(file, { stopOnError: true }), t.origin);
    if (!('jobId' in started)) throw new Error('expected a job');
    const done = await t.finished(started.jobId);
    expect(done).toMatchObject({ status: 'error', error: { code: 'QUERY_ERROR' } });
    expect(done.error?.message).toContain('line 2');
    expect(count(t.dbFile, 't')).toBe(1);
  });

  it('without stopOnError runs on and lists the first 20 errors with their lines', async () => {
    const t = setupTransfer({ init: 'CREATE TABLE t (n int);' });
    const file = path.join(t.dir, 'run.sql');
    const lines: string[] = [];
    for (let i = 0; i < 25; i++) lines.push('INSERT INTO missing VALUES (1);', 'INSERT INTO t VALUES (1);');
    writeFileSync(file, lines.join('\n'));
    const started = await startRunSqlFile(t.core.services, params(file, { stopOnError: false }), t.origin);
    if (!('jobId' in started)) throw new Error('expected a job');
    const done = await t.finished(started.jobId);
    expect(done.status).toBe('ok');
    expect(count(t.dbFile, 't')).toBe(25);
    const summary = done.summary ?? '';
    expect(summary).toContain('50 statements');
    expect(summary).toContain('25 failed');
    expect(summary).toContain('Line 1:');
    expect(summary).toContain('Line 39:');
    expect(summary).not.toContain('Line 41:');
    expect(summary).toContain('5 more');
  });

  it('stops within 2 s on cancel', async () => {
    const t = setupTransfer({ init: 'CREATE TABLE t (n int);', config: { safeMode: 'off' } });
    const file = path.join(t.dir, 'run.sql');
    writeFileSync(file, 'INSERT INTO t VALUES (1);\n'.repeat(200_000));
    const started = await startRunSqlFile(t.core.services, params(file), t.origin);
    if (!('jobId' in started)) throw new Error('expected a job');
    await vi.waitFor(() => expect(count(t.dbFile, 't')).toBeGreaterThan(0), { timeout: 5000 });
    const at = Date.now();
    t.core.services.jobs.cancel(started.jobId);
    expect((await t.finished(started.jobId)).status).toBe('cancelled');
    expect(Date.now() - at).toBeLessThan(2000);
    expect(count(t.dbFile, 't')).toBeLessThan(200_000);
  });

  it('stops before running anything at a byte that is not UTF-8 in the summarized statements', async () => {
    const t = setupTransfer({ init: 'CREATE TABLE t (s text);' });
    const file = path.join(t.dir, 'latin1.sql');
    writeFileSync(
      file,
      Buffer.from("INSERT INTO t VALUES ('ok');\nINSERT INTO t VALUES ('caf\xe9');\n", 'latin1'),
    );
    await expect(startRunSqlFile(t.core.services, params(file), t.origin)).rejects.toMatchObject(notUtf8(2));
    expect(count(t.dbFile, 't')).toBe(0);
  });

  it('stops before running anything at a byte that is not UTF-8 past the summarized statements', async () => {
    const t = setupTransfer({ init: 'CREATE TABLE t (s text);', config: { safeMode: 'off' } });
    const file = path.join(t.dir, 'late.sql');
    // Past the 64 KiB reads the summary needs for its 1,000 statements.
    writeFileSync(
      file,
      Buffer.concat([
        Buffer.from("INSERT INTO t VALUES ('ok');\n".repeat(6000)),
        Buffer.from("INSERT INTO t VALUES ('caf\xe9');\nINSERT INTO t VALUES ('after');\n", 'latin1'),
      ]),
    );
    const started = await startRunSqlFile(t.core.services, params(file, { stopOnError: false }), t.origin);
    if (!('jobId' in started)) throw new Error('expected a job');
    expect(await t.finished(started.jobId)).toMatchObject({ status: 'error', error: notUtf8(6001) });
    expect(count(t.dbFile, 't')).toBe(0);
  });

  it('runs a file with a UTF-8 byte-order mark and multi-byte characters cut across the read chunks unchanged', async () => {
    const t = setupTransfer({ init: 'CREATE TABLE t (s text);' });
    const file = path.join(t.dir, 'wide.sql');
    const bom = Buffer.from([0xef, 0xbb, 0xbf]);
    const start = "INSERT INTO t VALUES ('";
    // A ✓ that the first 64 KiB read cuts after its first byte, then more characters of 2, 3 and 4 bytes.
    const value = `${'x'.repeat(65_535 - bom.length - start.length)}✓${'Zoë ✓ 😀 '.repeat(20_000)}`;
    const bytes = Buffer.concat([bom, Buffer.from(`${start}${value}');\n`)]);
    expect(bytes.subarray(65_535, 65_538)).toEqual(Buffer.from('✓'));
    writeFileSync(file, bytes);
    const summary = await summarizeSqlFile(file, 'sqlite');
    expect(summary.statements[0]).toMatchObject({ start: 0, end: start.length + value.length + 2 });
    const started = await startRunSqlFile(t.core.services, params(file), t.origin);
    if (!('jobId' in started)) throw new Error('expected a job');
    expect((await t.finished(started.jobId)).status).toBe('ok');
    expect(valueOf(t.dbFile)).toBe(value);
  });

  it('fails with IO_ERROR for a missing file', async () => {
    const t = setupTransfer();
    await expect(
      startRunSqlFile(t.core.services, params(path.join(t.dir, 'missing.sql')), t.origin),
    ).rejects.toMatchObject({ code: 'IO_ERROR' });
  });
});
