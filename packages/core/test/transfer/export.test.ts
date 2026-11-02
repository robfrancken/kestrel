import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { CellValue, ExportFormat, ExportOptions } from '@suite/contracts';
import type { DriverDescriptor } from '@suite/driver-api';
import { mysqlDescriptor } from '@suite/driver-mysql';
import { postgresDescriptor } from '@suite/driver-postgres';
import { sqlserverDescriptor } from '@suite/driver-sqlserver';
import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';

import { columnKey } from '#core/transfer/insert-columns';
import { exportFileNames, startExport } from '#core/transfer/export/export';
import { resolveSource } from '#core/transfer/export/sources';
import { createExportFormatter, createTempFileWriter, ddlScript } from '#core/transfer/export/writer';
import { connectionConfig } from '../runtime/fakes';
import { setupTransfer } from './setup';

// Exports (WP 2.5 item 2, acceptance criterion 1): every format against golden files, every source kind, and the
// temporary-file discipline.

const COLUMNS = ['id', 'value'];

type Transfer = ReturnType<typeof setupTransfer>;

/** A string that breaks out of a MySQL literal whose quotes are only doubled (ROB-107). */
const HOSTILE = "x\\'); DROP TABLE t; -- ";
const hex = (text: string): string => Buffer.from(text).toString('hex');

/**
 * A complete result of `id` and `label` holding `rows`, recorded as coming from connection `my` on `engine`, or from
 * none (null). Connection `my` isn't saved: the engine recorded with the result is all its SQL needs (ROB-112).
 */
async function labelResult(
  t: Transfer,
  engine: 'mysql' | 'mariadb' | null,
  rows: CellValue[][],
): Promise<string> {
  const writer = t.core.services.results.create({
    columns: [
      { name: 'id', typeName: 'int', kind: 'number', nullable: false, source: null },
      { name: 'label', typeName: 'varchar', kind: 'text', nullable: true, source: null },
    ],
    runId: null,
    statementIndex: null,
    origin: t.origin,
    ...(engine ? { source: { connectionId: 'my', engine, savedAt: '2026-10-01T00:00:00.000Z' } } : {}),
  });
  await writer.append(rows);
  writer.complete({ truncated: false });
  return writer.id;
}

/** The file a SQL export of result `resultId` writes. */
async function exportResult(t: Transfer, resultId: string, options: ExportOptions): Promise<string> {
  const filePath = path.join(t.dir, 'r.sql');
  const { jobId } = await startExport(
    t.core.services,
    { source: { kind: 'result', resultId }, format: 'sql', options, filePath },
    t.origin,
  );
  expect((await t.finished(jobId)).status).toBe('ok');
  return readFileSync(filePath, 'utf8');
}

/** What a MySQL or MariaDB SQL export starts and ends with (ROB-107). */
const MYSQL_HEADER =
  'SET @OLD_CHARACTER_SET_CLIENT = @@CHARACTER_SET_CLIENT;\n' +
  'SET @OLD_CHARACTER_SET_RESULTS = @@CHARACTER_SET_RESULTS;\n' +
  'SET @OLD_COLLATION_CONNECTION = @@COLLATION_CONNECTION;\n' +
  'SET NAMES utf8mb4;\n' +
  'SET @OLD_SQL_MODE = @@SQL_MODE;\n' +
  "SET SQL_MODE = 'NO_AUTO_VALUE_ON_ZERO';\n\n";
const MYSQL_FOOTER =
  '\nSET SQL_MODE = @OLD_SQL_MODE;\n' +
  'SET CHARACTER_SET_CLIENT = @OLD_CHARACTER_SET_CLIENT;\n' +
  'SET CHARACTER_SET_RESULTS = @OLD_CHARACTER_SET_RESULTS;\n' +
  'SET COLLATION_CONNECTION = @OLD_COLLATION_CONNECTION;\n';

/** One row per CellValue kind (spec 02 §2.5), keyed by the kind's name. */
const SAMPLES: [string, CellValue][] = [
  ['null', null],
  ['true', true],
  ['false', false],
  ['number', 42.5],
  ['nonFinite', Number.NaN],
  ['text', 'He said "hi", then left;\nnew line\ttab ünïcödé ✓'],
  ['emptyText', ''],
  ['backslash', 'C:\\path'],
  ['bigint', { $t: 'bigint', v: '9223372036854775807' }],
  ['decimal', { $t: 'decimal', v: '12345.678900' }],
  ['date', { $t: 'date', v: '2026-09-30' }],
  ['time', { $t: 'time', v: '13:45:00.123456+02' }],
  ['timestamp', { $t: 'timestamp', v: '2026-09-30 13:45:00', tz: false }],
  ['timestamptz', { $t: 'timestamp', v: '2026-09-30 13:45:00+00', tz: true }],
  ['interval', { $t: 'interval', v: '1 day 02:00:00' }],
  ['json', { $t: 'json', v: '{"a":[1,2],"b":"x"}' }],
  ['binary', { $t: 'binary', size: 3, hex: 'deadbe' }],
  ['bytes', { $t: 'bytes', base64: Buffer.from([1, 2, 255]).toString('base64') }],
  ['array', { $t: 'array', v: [1, 'two', null] }],
  ['large', { $t: 'large', kind: 'text', size: 300_000, preview: 'long text…' }],
  ['other', { $t: 'other', v: '(1,2)', typeName: 'point' }],
];
const ROWS: CellValue[][] = SAMPLES.map(([id, value]) => [id, value]);

function render(format: ExportFormat, options: ExportOptions, extra: { sqlDialect?: boolean } = {}): string {
  const formatter = createExportFormatter(format, options, {
    columns: COLUMNS,
    tableName: 'samples',
    ...(extra.sqlDialect ? { dialect: postgresDescriptor.createDialect(null) } : {}),
  });
  // A dialect refuses `large` previews (they appear in row windows only, never in exported rows).
  const rows = extra.sqlDialect ? ROWS.filter(([id]) => id !== 'large') : ROWS;
  // Two batches, to prove batching doesn't change the output.
  return (
    formatter.begin() + formatter.rows(rows.slice(0, 7)) + formatter.rows(rows.slice(7)) + formatter.end()
  );
}

const GOLDEN: [string, ExportFormat, ExportOptions, { sqlDialect?: boolean }?][] = [
  ['csv/default.csv', 'csv', {}],
  [
    'csv/custom.csv',
    'csv',
    { delimiter: ';', quote: "'", escape: '\\', nullText: 'NULL', lineEnding: 'crlf' },
  ],
  ['csv/no-header.csv', 'csv', { header: false }],
  ['tsv/default.tsv', 'tsv', {}],
  ['tsv/null-crlf.tsv', 'tsv', { nullText: '\\N', lineEnding: 'crlf', header: false }],
  ['json/compact.json', 'json', {}],
  ['json/pretty.json', 'json', { pretty: true }],
  ['ndjson/default.ndjson', 'ndjson', {}],
  ['sql/generic.sql', 'sql', {}],
  ['sql/postgres-batched.sql', 'sql', { sqlRowsPerInsert: 4, sqlTableName: 'renamed' }, { sqlDialect: true }],
];

describe('export formats (golden files)', () => {
  for (const [file, format, options, extra] of GOLDEN) {
    it(`${format} ${JSON.stringify(options)} matches ${file}`, async () => {
      const text = render(format, options, extra);
      if (options.lineEnding === 'crlf') {
        // The repository stores text with LF (.gitattributes), so the golden holds LF and the CRLFs are counted:
        // one per line written, header included when there is one.
        const lines = SAMPLES.length + (options.header === false ? 0 : 1);
        expect(text.match(/\r\n/g)).toHaveLength(lines);
        await expect(text.replaceAll('\r\n', '\n')).toMatchFileSnapshot(`golden/${file}.golden`);
      } else {
        await expect(text).toMatchFileSnapshot(`golden/${file}.golden`);
      }
    });
  }

  it('quotes a CSV text that equals the NULL text, so NULL and text stay distinct', () => {
    const f = createExportFormatter('csv', { nullText: '' }, { columns: ['a', 'b'], tableName: 't' });
    expect(f.begin() + f.rows([[null, '']]) + f.end()).toBe('a,b\n,""\n');
  });

  it('writes valid JSON and NDJSON for every kind', () => {
    const json = JSON.parse(render('json', {})) as Record<string, unknown>[];
    expect(json).toHaveLength(SAMPLES.length);
    expect(json[0]).toEqual({ id: 'null', value: null });
    const lines = render('ndjson', {}).trimEnd().split('\n');
    expect(lines.map((l) => JSON.parse(l) as unknown)).toEqual(json);
    expect(JSON.parse(render('json', { pretty: true }))).toEqual(json);
  });

  it('writes an empty JSON array and nothing else for no rows', () => {
    const f = createExportFormatter('json', {}, { columns: COLUMNS, tableName: 't' });
    expect(f.begin() + f.end()).toBe('[]\n');
  });
});

// WP 5.3 plan §2.11: SQL Server runs a script batch by batch, so a T-SQL export ends a batch with a GO line every
// 1,000 statements and after the last, and an INSERT … VALUES holds at most the 1,000 rows SQL Server takes.
describe('SQL exports for SQL Server', () => {
  const rowsOf = (count: number): CellValue[][] =>
    Array.from({ length: count }, (_, i) => [i + 1, `v${i + 1}`]);
  const exported = (
    descriptor: Pick<DriverDescriptor, 'createDialect'>,
    options: ExportOptions,
    rows: CellValue[][],
  ) => {
    const f = createExportFormatter('sql', options, {
      columns: COLUMNS,
      tableName: 't',
      dialect: descriptor.createDialect(null),
    });
    return f.begin() + f.rows(rows.slice(0, 700)) + f.rows(rows.slice(700)) + f.end();
  };
  /** The 1-based numbers of the statements a GO line follows. */
  const goAfter = (text: string): number[] => {
    const found: number[] = [];
    let statements = 0;
    for (const line of text.split('\n')) {
      if (line.startsWith('INSERT')) statements++;
      if (line === 'GO') found.push(statements);
    }
    return found;
  };

  it('writes a GO line after statements 1,000, 2,000 and the last', () => {
    const text = exported(sqlserverDescriptor, {}, rowsOf(2500));
    expect(goAfter(text)).toEqual([1000, 2000, 2500]);
    expect(text.endsWith(';\nGO\n')).toBe(true);
    expect(text).toContain("INSERT INTO [t] ([id], [value]) VALUES (1000, N'v1000');\nGO\nINSERT INTO [t]");
  });

  it('holds at most 1,000 rows in one INSERT', () => {
    const text = exported(sqlserverDescriptor, { sqlRowsPerInsert: 5000 }, rowsOf(2500));
    const inserts = text.split('INSERT INTO').slice(1);
    expect(inserts.map((insert) => insert.match(/^ {2}\(/gm)?.length)).toEqual([1000, 1000, 500]);
    expect(goAfter(text)).toEqual([3]);
  });

  it("ends a table's DDL with a semicolon unless it ends with a GO line", () => {
    expect(ddlScript('CREATE TABLE t (a int)', '\n')).toBe('CREATE TABLE t (a int);\n\n');
    expect(ddlScript('CREATE TABLE [t] ([a] int);\nGO\n', '\r\n')).toBe(
      'CREATE TABLE [t] ([a] int);\r\nGO\r\n\r\n',
    );
    expect(ddlScript('  ', '\n')).toBe('');
  });

  it('writes no GO line for no rows, or for another engine', () => {
    expect(exported(sqlserverDescriptor, {}, [])).toBe('');
    expect(exported(postgresDescriptor, {}, rowsOf(2500))).not.toMatch(/^GO$/m);
    expect(
      exported(postgresDescriptor, { sqlRowsPerInsert: 5000 }, rowsOf(2500)).split('INSERT INTO'),
    ).toHaveLength(2);
  });
});

describe('createTempFileWriter', () => {
  it('writes to a temporary file and renames it on commit', async () => {
    const { dir } = setupTransfer();
    const target = path.join(dir, 'out.txt');
    const writer = await createTempFileWriter(target);
    await writer.write('hello ');
    expect(existsSync(target)).toBe(false);
    await writer.write('world');
    await writer.commit();
    expect(readFileSync(target, 'utf8')).toBe('hello world');
    expect(readdirSync(dir).filter((f) => f.includes('.part'))).toEqual([]);
  });

  it('removes the temporary file on abort', async () => {
    const { dir } = setupTransfer();
    const target = path.join(dir, 'out.txt');
    const writer = await createTempFileWriter(target);
    await writer.write('partial');
    await writer.abort();
    expect(existsSync(target)).toBe(false);
    expect(readdirSync(dir).filter((f) => f.startsWith('.out.txt'))).toEqual([]);
  });

  it('fails with IO_ERROR when the folder does not exist', async () => {
    const { dir } = setupTransfer();
    await expect(createTempFileWriter(path.join(dir, 'missing', 'out.txt'))).rejects.toMatchObject({
      code: 'IO_ERROR',
    });
  });

  it('replaces an existing file on commit, unless told not to: then it fails and leaves that file alone', async () => {
    const { dir } = setupTransfer();
    const target = path.join(dir, 'out.txt');
    writeFileSync(target, 'theirs');
    const replacing = await createTempFileWriter(target);
    await replacing.write('mine');
    await replacing.commit();
    expect(readFileSync(target, 'utf8')).toBe('mine');

    const fresh = path.join(dir, 'fresh.txt');
    const keeping = await createTempFileWriter(fresh, { replace: false });
    await keeping.write('new');
    // Another program creates the file while the export runs.
    writeFileSync(fresh, 'theirs');
    await expect(keeping.commit()).rejects.toMatchObject({ code: 'IO_ERROR', data: { code: 'EEXIST' } });
    expect(readFileSync(fresh, 'utf8')).toBe('theirs');
    await keeping.abort();
    expect(readdirSync(dir).filter((f) => f.includes('.part'))).toEqual([]);

    const created = await createTempFileWriter(path.join(dir, 'created.txt'), { replace: false });
    await created.write('new');
    await created.commit();
    expect(readFileSync(path.join(dir, 'created.txt'), 'utf8')).toBe('new');
    expect(readdirSync(dir).filter((f) => f.includes('.part'))).toEqual([]);
  });
});

const PEOPLE = `
  CREATE TABLE people (id INTEGER PRIMARY KEY, name TEXT NOT NULL, note TEXT);
  INSERT INTO people VALUES (1, 'Ann', 'first'), (2, 'Bob', NULL), (3, 'Cé "C"', 'line1
line2');
  CREATE TABLE pets (id INTEGER PRIMARY KEY, owner INTEGER, name TEXT);
  INSERT INTO pets VALUES (1, 1, 'Rex');
`;

const ref = (name: string) => ({
  connectionId: 'conn-1',
  database: null,
  schema: null,
  name,
  kind: 'table' as const,
});

const tempFiles = (dir: string): string[] => readdirSync(dir).filter((f) => f.endsWith('.part'));

describe('startExport sources', () => {
  it('exports a table with filters and sort, without a limit', async () => {
    const t = setupTransfer({ init: PEOPLE });
    const filePath = path.join(t.dir, 'people.csv');
    const { jobId } = await startExport(
      t.core.services,
      {
        source: {
          kind: 'table',
          ref: ref('people'),
          filters: {
            type: 'group',
            id: 'g',
            enabled: true,
            op: 'and',
            items: [{ type: 'condition', id: 'c', enabled: true, column: 'id', operator: 'gt', value: 1 }],
          },
          sort: [{ column: 'id', direction: 'desc' }],
        },
        format: 'csv',
        options: {},
        filePath,
      },
      t.origin,
    );
    const done = await t.finished(jobId);
    expect(done).toMatchObject({ status: 'ok', outputPath: filePath, error: null });
    expect(done.summary).toContain('2 rows');
    expect(readFileSync(filePath, 'utf8')).toBe('id,name,note\n3,"Cé ""C""","line1\nline2"\n2,Bob,\n');
    expect(tempFiles(t.dir)).toEqual([]);
    expect(t.core.services.jobs.list()).toMatchObject([{ jobId, status: 'ok', processed: 2, unit: 'rows' }]);
  });

  it('exports several tables, one file each, into a folder', async () => {
    const t = setupTransfer({ init: PEOPLE });
    const { jobId } = await startExport(
      t.core.services,
      {
        source: { kind: 'tables', refs: [ref('people'), ref('pets')] },
        format: 'ndjson',
        options: {},
        filePath: t.dir,
      },
      t.origin,
    );
    expect((await t.finished(jobId)).status).toBe('ok');
    expect(readFileSync(path.join(t.dir, 'pets.ndjson'), 'utf8')).toBe('{"id":1,"owner":1,"name":"Rex"}\n');
    expect(readFileSync(path.join(t.dir, 'people.ndjson'), 'utf8').split('\n')).toHaveLength(4);
  });

  it('adds CREATE TABLE from the table DDL and uses the dialect literals', async () => {
    const t = setupTransfer({ init: PEOPLE });
    const filePath = path.join(t.dir, 'pets.sql');
    const { jobId } = await startExport(
      t.core.services,
      {
        source: { kind: 'table', ref: ref('pets'), filters: null, sort: [] },
        format: 'sql',
        options: { sqlIncludeCreate: true },
        filePath,
      },
      t.origin,
    );
    expect((await t.finished(jobId)).status).toBe('ok');
    const text = readFileSync(filePath, 'utf8');
    expect(text).toMatch(/^CREATE TABLE pets/);
    expect(text).toContain(`INSERT INTO "pets" ("id", "owner", "name") VALUES (1, 1, 'Rex');`);
  });

  it('streams a query straight to the file, never through the result store', async () => {
    const t = setupTransfer({ init: PEOPLE });
    const create = vi.spyOn(t.core.services.results, 'create');
    const filePath = path.join(t.dir, 'q.tsv');
    const { jobId } = await startExport(
      t.core.services,
      {
        source: {
          kind: 'query',
          connectionId: 'conn-1',
          database: null,
          sql: 'SELECT name FROM people ORDER BY id',
        },
        format: 'tsv',
        options: { header: false },
        filePath,
      },
      t.origin,
    );
    expect((await t.finished(jobId)).status).toBe('ok');
    expect(readFileSync(filePath, 'utf8')).toBe('Ann\nBob\nCé "C"\n');
    expect(create).not.toHaveBeenCalled();
  });

  it('refuses a query that writes', async () => {
    const t = setupTransfer({ init: PEOPLE });
    await expect(
      startExport(
        t.core.services,
        {
          source: { kind: 'query', connectionId: 'conn-1', database: null, sql: 'DELETE FROM people' },
          format: 'csv',
          options: {},
          filePath: path.join(t.dir, 'x.csv'),
        },
        t.origin,
      ),
    ).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
  });

  it('exports an existing result through ResultStore.iterate', async () => {
    const t = setupTransfer();
    const writer = t.core.services.results.create({
      columns: [
        { name: 'n', typeName: 'int', kind: 'number', nullable: false, source: null },
        { name: 'd', typeName: 'date', kind: 'date', nullable: true, source: null },
      ],
      runId: null,
      statementIndex: null,
      origin: t.origin,
    });
    await writer.append([
      [1, { $t: 'date', v: '2026-01-01' }],
      [2, null],
    ]);
    writer.complete({ truncated: false });
    const iterate = vi.spyOn(t.core.services.results, 'iterate');
    const filePath = path.join(t.dir, 'r.json');
    const { jobId } = await startExport(
      t.core.services,
      { source: { kind: 'result', resultId: writer.id }, format: 'json', options: {}, filePath },
      t.origin,
    );
    expect((await t.finished(jobId)).status).toBe('ok');
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual([
      { n: 1, d: '2026-01-01' },
      { n: 2, d: null },
    ]);
    expect(iterate).toHaveBeenCalled();
    expect(t.core.services.jobs.list()[0]).toMatchObject({ processed: 2, total: 2 });
  });

  it("passes each table's SELECT, as the job's session writes it, through the gate", async () => {
    const t = setupTransfer({ init: PEOPLE });
    const check = vi.spyOn(t.core.services.safety, 'check');
    const { jobId } = await startExport(
      t.core.services,
      {
        source: { kind: 'tables', refs: [ref('people'), ref('pets')] },
        format: 'csv',
        options: {},
        filePath: t.dir,
      },
      t.origin,
    );
    expect((await t.finished(jobId)).status).toBe('ok');
    const gated = check.mock.calls.map(([input]) => input);
    expect(gated).toEqual([
      expect.objectContaining({
        connectionId: 'conn-1',
        sessionKey: `job:${jobId}`,
        origin: 'app',
        statements: [
          expect.objectContaining({ sql: expect.stringMatching(/^SELECT .* FROM "people"/) as string }),
        ],
      }),
      expect.objectContaining({
        sessionKey: `job:${jobId}`,
        statements: [
          expect.objectContaining({ sql: expect.stringMatching(/^SELECT .* FROM "pets"/) as string }),
        ],
      }),
    ]);
  });

  it("writes a MySQL table's rows with literals that read the same under every sql_mode", async () => {
    // ROB-100: the file runs in another session or client, whatever NO_BACKSLASH_ESCAPES the connection has.
    const t = setupTransfer();
    const resultId = await labelResult(t, 'mysql', [
      [1, HOSTILE],
      [2, "it's"],
    ]);
    t.core.services.results.setEditable(resultId, {
      table: { connectionId: 'my', database: 'db', schema: null, name: 't', kind: 'table' },
      keyColumns: ['id'],
    });
    expect(await exportResult(t, resultId, { sqlRowsPerInsert: 1 })).toBe(
      MYSQL_HEADER +
        `INSERT INTO \`t\` (\`id\`, \`label\`) VALUES (1, _utf8mb4 X'${hex(HOSTILE)}');\n` +
        "INSERT INTO `t` (`id`, `label`) VALUES (2, 'it''s');\n" +
        MYSQL_FOOTER,
    );
  });

  // ROB-107: a result that isn't editable (a join, any result of a read-only connection) is written for the
  // connection it came from, and a MySQL file sets up the session that reads it: SHOW CREATE output and its own
  // literals read as they were written only without NO_BACKSLASH_ESCAPES and ANSI_QUOTES.
  it.each(['mysql', 'mariadb'] as const)(
    'writes a %s result that is not editable in the engine quoting, inside a session set-up',
    async (engine) => {
      const t = setupTransfer();
      const resultId = await labelResult(t, engine, [
        [1, HOSTILE],
        [2, 'emoji 😀'],
      ]);
      t.core.services.results.setEditable(resultId, null, 'multipleTables');
      expect(await exportResult(t, resultId, { sqlRowsPerInsert: 1, lineEnding: 'crlf' })).toBe(
        (
          MYSQL_HEADER +
          `INSERT INTO \`result\` (\`id\`, \`label\`) VALUES (1, _utf8mb4 X'${hex(HOSTILE)}');\n` +
          "INSERT INTO `result` (`id`, `label`) VALUES (2, 'emoji 😀');\n" +
          MYSQL_FOOTER
        ).replaceAll('\n', '\r\n'),
      );
    },
  );

  it('refuses a SQL export of a result whose connection is not known before the job starts', async () => {
    const t = setupTransfer();
    const resultId = await labelResult(t, null, [[1, 'a']]);
    await expect(
      startExport(
        t.core.services,
        {
          source: { kind: 'result', resultId },
          format: 'sql',
          options: {},
          filePath: path.join(t.dir, 'r.sql'),
        },
        t.origin,
      ),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(t.core.services.jobs.list()).toEqual([]);
    const csv = path.join(t.dir, 'r.csv');
    const { jobId } = await startExport(
      t.core.services,
      { source: { kind: 'result', resultId }, format: 'csv', options: { header: false }, filePath: csv },
      t.origin,
    );
    expect((await t.finished(jobId)).status).toBe('ok');
    expect(readFileSync(csv, 'utf8')).toBe('1,a\n');
  });

  it('removes the temporary file when the export fails', async () => {
    const t = setupTransfer({ init: PEOPLE });
    const filePath = path.join(t.dir, 'bad.csv');
    const { jobId } = await startExport(
      t.core.services,
      {
        source: { kind: 'query', connectionId: 'conn-1', database: null, sql: 'SELECT * FROM missing_table' },
        format: 'csv',
        options: {},
        filePath,
      },
      t.origin,
    );
    expect(await t.finished(jobId)).toMatchObject({ status: 'error', error: { code: 'QUERY_ERROR' } });
    expect(existsSync(filePath)).toBe(false);
    expect(tempFiles(t.dir)).toEqual([]);
  });

  it('stops within 2 s on cancel and removes the temporary file', async () => {
    const t = setupTransfer();
    const filePath = path.join(t.dir, 'big.csv');
    const { jobId } = await startExport(
      t.core.services,
      {
        source: {
          kind: 'query',
          connectionId: 'conn-1',
          database: null,
          sql: 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 50000000) SELECT i, i * 2 FROM n',
        },
        format: 'csv',
        options: {},
        filePath,
      },
      t.origin,
    );
    await vi.waitFor(() => expect(t.core.services.jobs.list()[0]?.processed).toBeGreaterThan(0), {
      timeout: 5000,
    });
    const started = Date.now();
    t.core.services.jobs.cancel(jobId);
    expect((await t.finished(jobId)).status).toBe('cancelled');
    expect(Date.now() - started).toBeLessThan(2000);
    await vi.waitFor(() => expect(tempFiles(t.dir)).toEqual([]));
    expect(existsSync(filePath)).toBe(false);
  });

  it('fails with IO_ERROR before starting when the folder does not exist', async () => {
    const t = setupTransfer({ init: PEOPLE });
    await expect(
      startExport(
        t.core.services,
        {
          source: { kind: 'table', ref: ref('people'), filters: null, sort: [] },
          format: 'csv',
          options: {},
          filePath: path.join(t.dir, 'nope', 'p.csv'),
        },
        t.origin,
      ),
    ).rejects.toMatchObject({ code: 'IO_ERROR' });
  });
});

/** A table with a virtual and a stored generated column, which take no value in an INSERT (ROB-112). */
const SIZES = `
  CREATE TABLE sizes (
    id INTEGER PRIMARY KEY,
    w INTEGER NOT NULL,
    area INTEGER GENERATED ALWAYS AS (w * w) VIRTUAL,
    label TEXT GENERATED ALWAYS AS ('w' || w) STORED,
    note TEXT
  );
  INSERT INTO sizes (id, w, note) VALUES (1, 2, 'a'), (2, 3, NULL);
`;

const SIZES_ROWS = [
  [1, 2, 4, 'w2', 'a'],
  [2, 3, 9, 'w3', null],
];

/** The rows of `sizes` in the SQLite database `file`. */
function sizesIn(file: string): unknown[] {
  const db = new Database(file, { readonly: true });
  try {
    return db.prepare('SELECT * FROM sizes ORDER BY id').raw().all();
  } finally {
    db.close();
  }
}

describe('SQL exports (ROB-112)', () => {
  // A result's rows are exported whole: the store hands the export full values, never the previews a grid window
  // shows for text over 256 KB and for binary.
  it.each([
    ['postgres', postgresDescriptor],
    ['mysql', mysqlDescriptor],
  ] as const)('exports a %s result with a 1 MB text and a 10 KB blob exactly', async (engine, descriptor) => {
    const t = setupTransfer();
    const text = 'é'.repeat(512 * 1024);
    const blob: CellValue = { $t: 'bytes', base64: randomBytes(10 * 1024).toString('base64') };
    const writer = t.core.services.results.create({
      columns: [
        { name: 'body', typeName: 'text', kind: 'text', nullable: true, source: null },
        { name: 'data', typeName: 'blob', kind: 'binary', nullable: true, source: null },
      ],
      runId: null,
      statementIndex: null,
      origin: t.origin,
      source: { connectionId: 'db', engine, savedAt: '2026-10-01T00:00:00.000Z' },
    });
    await writer.append([[text, blob]]);
    writer.complete({ truncated: false });
    const dialect = descriptor.createDialect(null);
    const [table, body, data] = ['result', 'body', 'data'].map((name) => dialect.quoteIdentifier(name));
    const insert = `INSERT INTO ${table} (${body}, ${data}) VALUES (${dialect.literal(text)}, ${dialect.literal(blob)});\n`;
    expect(dialect.literal(blob)).toContain(Buffer.from(blob.base64, 'base64').toString('hex'));
    expect(await exportResult(t, writer.id, {})).toBe(
      engine === 'mysql' ? MYSQL_HEADER + insert + MYSQL_FOOTER : insert,
    );
  });

  it('writes a result for the engine it recorded after its connection is saved with another engine, or deleted', async () => {
    const t = setupTransfer();
    const resultId = await labelResult(t, 'mysql', [[1, HOSTILE]]);
    const expected =
      MYSQL_HEADER +
      `INSERT INTO \`result\` (\`id\`, \`label\`) VALUES (1, _utf8mb4 X'${hex(HOSTILE)}');\n` +
      MYSQL_FOOTER;
    t.core.services.store.connections.save(connectionConfig({ id: 'my', engine: 'postgres', port: 5432 }));
    expect(await exportResult(t, resultId, {})).toBe(expected);
    t.core.services.store.connections.delete('my');
    expect(await exportResult(t, resultId, {})).toBe(expected);
  });

  it("leaves a table's generated columns out of its INSERTs, and the file replays to the same rows", async () => {
    const t = setupTransfer({ init: SIZES });
    const filePath = path.join(t.dir, 'sizes.sql');
    const { jobId } = await startExport(
      t.core.services,
      {
        source: { kind: 'table', ref: ref('sizes'), filters: null, sort: [] },
        format: 'sql',
        options: { sqlIncludeCreate: true },
        filePath,
      },
      t.origin,
    );
    expect((await t.finished(jobId)).status).toBe('ok');
    const text = readFileSync(filePath, 'utf8');
    expect(text).toContain(
      `INSERT INTO "sizes" ("id", "w", "note") VALUES (1, 2, 'a');\n` +
        'INSERT INTO "sizes" ("id", "w", "note") VALUES (2, 3, NULL);\n',
    );
    const replayed = path.join(t.dir, 'replayed.db');
    const db = new Database(replayed);
    db.exec(text);
    db.close();
    expect(sizesIn(replayed)).toEqual(SIZES_ROWS);
    expect(sizesIn(t.dbFile)).toEqual(SIZES_ROWS);
  });

  it('keeps generated columns in the other formats', async () => {
    const t = setupTransfer({ init: SIZES });
    const filePath = path.join(t.dir, 'sizes.csv');
    const { jobId } = await startExport(
      t.core.services,
      {
        source: { kind: 'table', ref: ref('sizes'), filters: null, sort: [] },
        format: 'csv',
        options: {},
        filePath,
      },
      t.origin,
    );
    expect((await t.finished(jobId)).status).toBe('ok');
    expect(readFileSync(filePath, 'utf8')).toBe('id,w,area,label,note\n1,2,4,w2,a\n2,3,9,w3,\n');
  });

  it("leaves the generated columns of an editable result's table out of its INSERTs", async () => {
    const t = setupTransfer({ init: SIZES });
    await t.core.services.connections.open('conn-1', t.origin);
    const page = await t.client.table.page({
      ref: ref('sizes'),
      filters: null,
      sort: [{ column: 'id', direction: 'asc' }],
      offset: 0,
      limit: 100,
    });
    expect(page.result.editable).toMatchObject({ table: { name: 'sizes' } });
    expect(await exportResult(t, page.result.resultId, {})).toBe(
      `INSERT INTO "sizes" ("id", "w", "note") VALUES (1, 2, 'a');\n` +
        'INSERT INTO "sizes" ("id", "w", "note") VALUES (2, 3, NULL);\n',
    );
  });

  it('starts the file with the BOM when asked, before a SQL set-up or DDL', async () => {
    const t = setupTransfer({ init: PEOPLE });
    const resultId = await labelResult(t, 'mysql', [[1, 'a']]);
    expect(await exportResult(t, resultId, { bom: true })).toBe(
      '\uFEFF' + MYSQL_HEADER + "INSERT INTO `result` (`id`, `label`) VALUES (1, 'a');\n" + MYSQL_FOOTER,
    );
    expect(await exportResult(t, resultId, {})).toBe(
      MYSQL_HEADER + "INSERT INTO `result` (`id`, `label`) VALUES (1, 'a');\n" + MYSQL_FOOTER,
    );
    for (const [format, options] of [
      ['sql', { sqlIncludeCreate: true, bom: true }],
      ['csv', { bom: true }],
    ] as const) {
      const filePath = path.join(t.dir, `pets.${format}`);
      const { jobId } = await startExport(
        t.core.services,
        { source: { kind: 'table', ref: ref('pets'), filters: null, sort: [] }, format, options, filePath },
        t.origin,
      );
      expect((await t.finished(jobId)).status).toBe('ok');
      expect(readFileSync(filePath, 'utf8')).toMatch(
        format === 'sql' ? /^\uFEFFCREATE TABLE pets/ : /^\uFEFFid,/,
      );
    }
  });
});

/** Tables whose columns a result can alias: `g` and `total` are generated (ROB-112 review). */
const ALIASED = `
  CREATE TABLE t (id INTEGER PRIMARY KEY, a INTEGER, g INTEGER GENERATED ALWAYS AS (a * 2));
  INSERT INTO t (id, a) VALUES (1, 2), (2, 5);
  CREATE TABLE prices (id INTEGER PRIMARY KEY, price INTEGER, qty INTEGER, total INTEGER GENERATED ALWAYS AS (price * qty));
  INSERT INTO prices (id, price, qty) VALUES (1, 10, 3);
  CREATE TABLE pair (id INTEGER PRIMARY KEY, a TEXT, b TEXT);
  INSERT INTO pair VALUES (1, 'x', 'y');
`;

/** When connection conn-1 was last saved, as setupTransfer saves it. */
const SAVED_AT = '2026-10-01T00:00:00.000Z';

/**
 * An editable result of `table` on conn-1, as the query runner keeps one: each column is [its name, the table column
 * it was read from]. `savedAt` is the saved connection's version the rows were read through.
 */
async function editableResult(
  t: Transfer,
  table: string,
  columns: [name: string, from: string][],
  rows: CellValue[][],
  savedAt = SAVED_AT,
): Promise<string> {
  const resultId = await sourcedResult(t, table, columns, rows, savedAt);
  t.core.services.results.setEditable(resultId, { table: ref(table), keyColumns: ['id'] });
  return resultId;
}

/**
 * A result of conn-1 that isn't editable (a read-only connection, no key): each column is [its name, the column of
 * `table` it was read from, or null for a computed one].
 */
async function sourcedResult(
  t: Transfer,
  table: string,
  columns: [name: string, from: string | null][],
  rows: CellValue[][],
  savedAt = SAVED_AT,
): Promise<string> {
  const writer = t.core.services.results.create({
    columns: columns.map(([name, from]) => ({
      name,
      typeName: 'INTEGER',
      kind: 'number',
      nullable: true,
      source: from === null ? null : { database: 'main', schema: null, table, column: from },
    })),
    runId: null,
    statementIndex: null,
    origin: t.origin,
    source: { connectionId: 'conn-1', engine: 'sqlite', savedAt },
  });
  await writer.append(rows);
  writer.complete({ truncated: false });
  return writer.id;
}

/**
 * Copy as SQL INSERT of every row of `resultId` and columns [colStart, colEnd), into `table`, or with no table named
 * (null), as the renderer copies a result whose columns don't all come from one table.
 */
async function copyInsert(
  t: Transfer,
  resultId: string,
  table: string | null,
  colStart = 0,
  colEnd?: number,
) {
  const { rowCount, columns } = t.core.services.results.info(resultId);
  const { text } = await t.client.results.copy({
    resultId,
    ranges: [{ rowStart: 0, rowEnd: rowCount, colStart, colEnd: colEnd ?? columns.length }],
    format: 'sqlInsert',
    includeHeaders: false,
    ...(table === null ? {} : { tableName: table }),
  });
  return text;
}

// ROB-112 review: an editable result's INSERT goes into its table, so each column is written into the table column it
// was read from (source.column), and a generated column is decided by that, never by the alias. Deciding by name
// silently wrote one column's values into another.
describe('SQL INSERTs of editable results (ROB-112)', () => {
  it('writes an aliased column into the column it was read from, and leaves a generated one out', async () => {
    const t = setupTransfer({ init: ALIASED });
    await t.core.services.connections.open('conn-1', t.origin);
    // SELECT id, g AS a, a AS g FROM t
    const resultId = await editableResult(
      t,
      't',
      [
        ['id', 'id'],
        ['a', 'g'],
        ['g', 'a'],
      ],
      [
        [1, 4, 2],
        [2, 10, 5],
      ],
    );
    const inserts = [
      'INSERT INTO "t" ("id", "a") VALUES (1, 2);',
      'INSERT INTO "t" ("id", "a") VALUES (2, 5);',
    ];
    const text = await exportResult(t, resultId, {});
    expect(text).toBe(`${inserts.join('\n')}\n`);
    expect(await copyInsert(t, resultId, 't')).toBe(inserts.join('\n'));
    const replayed = new Database(':memory:');
    replayed.exec(
      'CREATE TABLE t (id INTEGER PRIMARY KEY, a INTEGER, g INTEGER GENERATED ALWAYS AS (a * 2))',
    );
    replayed.exec(text);
    expect(replayed.prepare('SELECT id, a, g FROM t ORDER BY id').raw().all()).toEqual([
      [1, 2, 4],
      [2, 5, 10],
    ]);
    replayed.close();
  });

  it('keeps a column whose alias is the name of a generated column', async () => {
    const t = setupTransfer({ init: ALIASED });
    await t.core.services.connections.open('conn-1', t.origin);
    // SELECT id, price AS total FROM prices
    const resultId = await editableResult(
      t,
      'prices',
      [
        ['id', 'id'],
        ['total', 'price'],
      ],
      [[1, 10]],
    );
    const insert = 'INSERT INTO "prices" ("id", "price") VALUES (1, 10);';
    expect(await exportResult(t, resultId, {})).toBe(`${insert}\n`);
    expect(await copyInsert(t, resultId, 'prices')).toBe(insert);
  });

  it('writes swapped aliases into their own columns, a repeated column once, and a range of columns', async () => {
    const t = setupTransfer({ init: ALIASED });
    // SELECT id, a AS b, b AS a, a AS a2 FROM pair
    const resultId = await editableResult(
      t,
      'pair',
      [
        ['id', 'id'],
        ['b', 'a'],
        ['a', 'b'],
        ['a2', 'a'],
      ],
      [[1, 'x', 'y', 'x']],
    );
    const insert = `INSERT INTO "pair" ("id", "a", "b") VALUES (1, 'x', 'y');`;
    expect(await exportResult(t, resultId, {})).toBe(`${insert}\n`);
    expect(await copyInsert(t, resultId, 'pair')).toBe(insert);
    expect(await copyInsert(t, resultId, 'pair', 1, 3)).toBe(
      `INSERT INTO "pair" ("a", "b") VALUES ('x', 'y');`,
    );
    // Other formats keep the result's own columns.
    const { text } = await t.client.results.copy({
      resultId,
      ranges: [{ rowStart: 0, rowEnd: 1, colStart: 0, colEnd: 4 }],
      format: 'csv',
      includeHeaders: true,
    });
    expect(text).toBe('id,b,a,a2\n1,x,y,x');
  });

  it("reads the table's generated columns fresh, so a column another client changed is written", async () => {
    const t = setupTransfer({ init: SIZES });
    const exportSizes = async (): Promise<string> => {
      const filePath = path.join(t.dir, 'sizes.sql');
      const { jobId } = await startExport(
        t.core.services,
        {
          source: { kind: 'table', ref: ref('sizes'), filters: null, sort: [] },
          format: 'sql',
          options: {},
          filePath,
        },
        t.origin,
      );
      expect((await t.finished(jobId)).status).toBe('ok');
      return readFileSync(filePath, 'utf8');
    };
    expect(await exportSizes()).toContain(`INSERT INTO "sizes" ("id", "w", "note") VALUES (1, 2, 'a');`);
    // The structure is cached by now; another client makes area and label plain columns.
    t.sql(`
      DROP TABLE sizes;
      CREATE TABLE sizes (id INTEGER PRIMARY KEY, w INTEGER NOT NULL, area INTEGER, label TEXT, note TEXT);
      INSERT INTO sizes VALUES (1, 2, 40, 'w2', 'a');
    `);
    expect(await exportSizes()).toBe(
      `INSERT INTO "sizes" ("id", "w", "area", "label", "note") VALUES (1, 2, 40, 'w2', 'a');\n`,
    );
  });

  it("never opens a result's connection: closed, every column is written and a generated one fails on replay", async () => {
    const t = setupTransfer({ init: ALIASED });
    const resultId = await editableResult(
      t,
      't',
      [
        ['id', 'id'],
        ['a', 'a'],
        ['g', 'g'],
      ],
      [[1, 2, 4]],
    );
    const insert = 'INSERT INTO "t" ("id", "a", "g") VALUES (1, 2, 4);';
    expect(await exportResult(t, resultId, {})).toBe(`${insert}\n`);
    expect(await copyInsert(t, resultId, 't')).toBe(insert);
    expect(t.core.services.connections.info('conn-1')).toBeNull();
  });

  it('never reads the table on a connection saved again since the rows were read', async () => {
    const t = setupTransfer({ init: ALIASED });
    await t.core.services.connections.open('conn-1', t.origin);
    const resultId = await editableResult(
      t,
      't',
      [
        ['id', 'id'],
        ['a', 'a'],
        ['g', 'g'],
      ],
      [[1, 2, 4]],
      '2026-09-01T00:00:00.000Z',
    );
    const insert = 'INSERT INTO "t" ("id", "a", "g") VALUES (1, 2, 4);';
    expect(await exportResult(t, resultId, {})).toBe(`${insert}\n`);
    expect(await copyInsert(t, resultId, 't')).toBe(insert);
  });
});

// ROB-112 re-check: a Copy range is applied before generated columns and repeats are left out, so a range never
// loses a column to one outside it, and one that keeps no column is refused: MySQL and MariaDB run
// INSERT INTO t () VALUES () and add a row of defaults.
describe('Copy as SQL INSERT of part of a result (ROB-112)', () => {
  it("refuses a range that holds only a generated column's cells", async () => {
    const t = setupTransfer({ init: ALIASED });
    await t.core.services.connections.open('conn-1', t.origin);
    const resultId = await editableResult(
      t,
      't',
      [
        ['id', 'id'],
        ['a', 'a'],
        ['g', 'g'],
      ],
      [[1, 2, 4]],
    );
    await expect(copyInsert(t, resultId, 't', 2, 3)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('writes a repeated column in a range without its first occurrence', async () => {
    const t = setupTransfer({ init: ALIASED });
    // SELECT id, a AS b, b AS a, a AS a2 FROM pair
    const resultId = await editableResult(
      t,
      'pair',
      [
        ['id', 'id'],
        ['b', 'a'],
        ['a', 'b'],
        ['a2', 'a'],
      ],
      [[1, 'x', 'y', 'x']],
    );
    expect(await copyInsert(t, resultId, 'pair', 3, 4)).toBe(`INSERT INTO "pair" ("a") VALUES ('x');`);
    // SELECT a AS x, id, a AS y FROM pair, columns 1–2: y is the range's only `a`.
    const second = await editableResult(
      t,
      'pair',
      [
        ['x', 'a'],
        ['id', 'id'],
        ['y', 'a'],
      ],
      [['x', 1, 'x']],
    );
    expect(await copyInsert(t, second, 'pair', 1, 3)).toBe(`INSERT INTO "pair" ("id", "a") VALUES (1, 'x');`);
  });

  // The renderer copies a result read from one table into that table even when it isn't editable (a read-only
  // connection, no key, a self-join), so the names are the table's columns, never the aliases.
  it('writes a result that is not editable, read from one table, into the columns it was read from', async () => {
    const t = setupTransfer({ init: ALIASED });
    // SELECT a AS b, b AS a, a AS a2 FROM pair on a read-only connection
    const resultId = await sourcedResult(
      t,
      'pair',
      [
        ['b', 'a'],
        ['a', 'b'],
        ['a2', 'a'],
      ],
      [['x', 'y', 'x']],
    );
    expect(await copyInsert(t, resultId, 'pair')).toBe(`INSERT INTO "pair" ("a", "b") VALUES ('x', 'y');`);
    // The export writes such a result into the generic `result`, under its own names.
    expect(await exportResult(t, resultId, {})).toBe(
      `INSERT INTO "result" ("b", "a", "a2") VALUES ('x', 'y', 'x');\n`,
    );
  });

  it('writes a result with a computed column into the generic result, under its own names', async () => {
    const t = setupTransfer({ init: ALIASED });
    // SELECT id, price * qty AS total FROM prices
    const resultId = await sourcedResult(
      t,
      'prices',
      [
        ['id', 'id'],
        ['total', null],
      ],
      [[1, 30]],
    );
    expect(await copyInsert(t, resultId, null)).toBe('INSERT INTO "result" ("id", "total") VALUES (1, 30);');
    // Without one source table, an INSERT into the table a caller names keeps the result's own names.
    expect(await copyInsert(t, resultId, 'totals')).toBe(
      'INSERT INTO "totals" ("id", "total") VALUES (1, 30);',
    );
  });

  // The table browser names the object it shows. A view's page reports its base table's columns, but the page's names
  // are the view's own, so an INSERT into the view keeps them.
  it('writes a page of a view, read from one table, into the view under its own names', async () => {
    const t = setupTransfer({ init: ALIASED });
    // CREATE VIEW swapped AS SELECT id, a AS b, b AS a FROM pair
    const resultId = await sourcedResult(
      t,
      'pair',
      [
        ['id', 'id'],
        ['b', 'a'],
        ['a', 'b'],
      ],
      [[1, 'x', 'y']],
    );
    expect(await copyInsert(t, resultId, 'swapped')).toBe(
      `INSERT INTO "swapped" ("id", "b", "a") VALUES (1, 'x', 'y');`,
    );
    expect(await copyInsert(t, resultId, null)).toBe(
      `INSERT INTO "pair" ("id", "a", "b") VALUES (1, 'x', 'y');`,
    );
  });

  it('writes every column when the table was dropped while the connection is open', async () => {
    const t = setupTransfer({ init: ALIASED });
    await t.core.services.connections.open('conn-1', t.origin);
    const resultId = await editableResult(
      t,
      't',
      [
        ['id', 'id'],
        ['a', 'a'],
        ['g', 'g'],
      ],
      [[1, 2, 4]],
    );
    t.sql('DROP TABLE t');
    const insert = 'INSERT INTO "t" ("id", "a", "g") VALUES (1, 2, 4);';
    expect(await exportResult(t, resultId, {})).toBe(`${insert}\n`);
    expect(await copyInsert(t, resultId, 't')).toBe(insert);
  });
});

describe('columnKey', () => {
  it('compares column names the way the engine does', () => {
    for (const engine of ['mysql', 'mariadb'])
      expect(columnKey(engine)('Área')).toBe(columnKey(engine)('área'));
    expect(columnKey('sqlite')('AREA')).toBe(columnKey('sqlite')('area'));
    // SQLite folds ASCII letters only.
    expect(columnKey('sqlite')('É')).not.toBe(columnKey('sqlite')('é'));
    expect(columnKey('postgres')('Area')).not.toBe(columnKey('postgres')('area'));
    expect(columnKey(null)('Area')).not.toBe(columnKey(null)('area'));
  });
});

describe('export sources', () => {
  it('a sink that fails on the columns fails the feed, never as an unhandled rejection', async () => {
    const t = setupTransfer();
    await t.core.services.connections.open('conn-1', t.origin);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const [unit] = await resolveSource(t.core.services, {
        kind: 'query',
        connectionId: 'conn-1',
        database: null,
        sql: 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200000) SELECT i FROM n',
      });
      const job = { jobId: 'feed-test', signal: new AbortController().signal, progress: () => undefined };
      await expect(
        unit!.feed(job, {
          columns: () => Promise.reject(new Error('disk full')),
          rows: () => new Promise((r) => setTimeout(r, 1)),
        }),
      ).rejects.toThrow('disk full');
      await new Promise((r) => setTimeout(r, 50));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

describe('exportFileNames', () => {
  const ref = (schema: string | null, name: string) => ({ schema, name });

  it('names each file after its table', () => {
    expect(exportFileNames([ref('public', 'users'), ref('public', 'orders')], 'csv')).toEqual([
      'users.csv',
      'orders.csv',
    ]);
  });

  it('adds the schema when two tables share a name, then a counter', () => {
    expect(
      exportFileNames([ref('public', 'users'), ref('audit', 'users'), ref('audit', 'users')], 'csv'),
    ).toEqual(['users.csv', 'audit.users.csv', 'audit.users-2.csv']);
  });

  it('takes the next free name where the folder already has a file of that name, in any case', () => {
    expect(
      exportFileNames([ref('public', 'seed'), ref('public', 'users')], 'sql', [
        'SEED.sql',
        'users.sql',
        'Users-2.sql',
      ]),
    ).toEqual(['seed-2.sql', 'users-3.sql']);
  });

  it('keeps every file inside the folder and valid on Windows', () => {
    expect(
      exportFileNames([ref(null, '../x'), ref(null, 'a:b*c?"<>|'), ref(null, '..'), ref(null, 'CON')], 'sql'),
    ).toEqual(['.._x.sql', 'a_b_c_____.sql', '_.sql', '_CON.sql']);
  });
});
