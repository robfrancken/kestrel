import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { CellValue, ExportFormat, ExportOptions } from '@suite/contracts';
import { postgresDescriptor } from '@suite/driver-postgres';
import { describe, expect, it, vi } from 'vitest';

import { exportFileNames, startExport } from '#core/transfer/export/export';
import { resolveSource } from '#core/transfer/export/sources';
import { createExportFormatter, createTempFileWriter } from '#core/transfer/export/writer';
import { connectionConfig } from '../runtime/fakes';
import { setupTransfer } from './setup';

// Exports (WP 2.5 item 2, acceptance criterion 1): every format against golden files, every source kind, and the
// temporary-file discipline.

const COLUMNS = ['id', 'value'];

type Transfer = ReturnType<typeof setupTransfer>;

/** A string that breaks out of a MySQL literal whose quotes are only doubled (ROB-107). */
const HOSTILE = "x\\'); DROP TABLE t; -- ";
const hex = (text: string): string => Buffer.from(text).toString('hex');

/** A complete result of `id` and `label` holding `rows`, from connection `my` on `engine`, or from none (null). */
async function labelResult(
  t: Transfer,
  engine: 'mysql' | 'mariadb' | null,
  rows: CellValue[][],
): Promise<string> {
  if (engine) t.core.services.store.connections.save(connectionConfig({ id: 'my', engine, port: 3306 }));
  const writer = t.core.services.results.create({
    columns: [
      { name: 'id', typeName: 'int', kind: 'number', nullable: false, source: null },
      { name: 'label', typeName: 'varchar', kind: 'text', nullable: true, source: null },
    ],
    runId: null,
    statementIndex: null,
    origin: t.origin,
    ...(engine ? { connectionId: 'my' } : {}),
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
  ['csv/no-header-bom.csv', 'csv', { header: false, bom: true }],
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

  it('starts with a BOM only when asked', () => {
    expect(render('csv', { bom: true }).startsWith('\uFEFF')).toBe(true);
    expect(render('csv', {}).startsWith('\uFEFF')).toBe(false);
  });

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

  it('keeps every file inside the folder and valid on Windows', () => {
    expect(
      exportFileNames([ref(null, '../x'), ref(null, 'a:b*c?"<>|'), ref(null, '..'), ref(null, 'CON')], 'sql'),
    ).toEqual(['.._x.sql', 'a_b_c_____.sql', '_.sql', '_CON.sql']);
  });
});
