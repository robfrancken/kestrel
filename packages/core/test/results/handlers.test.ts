import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { CellValue, ColumnMeta } from '@suite/contracts';
import { createCoreClient, createMemoryPair, type CoreClient } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { pathGrantsOf } from '#core/files';
import { silentLogger, startCore, type CoreHandle } from '#core/index';
import type { ResultSource } from '#core/services';
import { connectionConfig } from '../runtime/fakes';
import { column, origin } from './helpers';

// results.* through startCore (spec 02 §5.11). Results come from services.results.create, as the query runner (1.6c)
// and table pages (1.6d) will create them.

let root: string;
let core: CoreHandle;
let client: CoreClient;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'suite-results-handlers-'));
  core = startCore({
    parentPort: null,
    paths: {
      dataDir: path.join(root, 'data'),
      tempDir: path.join(root, 'tmp'),
      logsDir: path.join(root, 'logs'),
    },
    logger: silentLogger,
    validateResults: true,
  });
  const [a, b] = createMemoryPair();
  core.connect(b);
  client = createCoreClient(a, { windowId: 'w1', validateResults: true });
});

afterEach(() => {
  core.close();
  rmSync(root, { recursive: true, force: true });
});

const COLUMNS: ColumnMeta[] = [column('id', 'number'), column('name'), column('data', 'binary')];
const BYTES = Buffer.from([0, 1, 2, 250, 255]);
const BIG_TEXT = 'é'.repeat(200 * 1024);
const ROWS: CellValue[][] = [
  [1, 'Ada', { $t: 'bytes', base64: BYTES.toString('base64') }],
  [2, 'Grace, "Amazing"', null],
  [3, BIG_TEXT, null],
];

/** A path the user chose in the save dialog (ROB-99). */
async function chosen(file: string): Promise<string> {
  await pathGrantsOf(core.services).grant('write', [file]);
  return file;
}

async function result(rows = ROWS, complete = true, source?: ResultSource): Promise<string> {
  const writer = core.services.results.create({
    columns: COLUMNS,
    runId: 'run',
    statementIndex: 0,
    origin,
    ...(source === undefined ? {} : { source }),
  });
  await writer.append(rows);
  if (complete) writer.complete({ truncated: false });
  return writer.id;
}

describe('results.info, rows and cell', () => {
  it('describes a result', async () => {
    const id = await result();
    expect(await client.results.info({ resultId: id })).toMatchObject({
      resultId: id,
      rowCount: 3,
      complete: true,
      columns: COLUMNS,
    });
  });

  it('serves windows with binary and large previews', async () => {
    const id = await result();
    const { offset, rows } = await client.results.rows({ resultId: id, offset: 0, limit: 5000 });
    expect(offset).toBe(0);
    expect(rows[0]).toEqual([1, 'Ada', { $t: 'binary', size: 5, hex: BYTES.toString('hex') }]);
    expect(rows[2]?.[1]).toMatchObject({ $t: 'large', kind: 'text' });
  });

  it('rejects a limit over 5,000', async () => {
    const id = await result();
    await expect(client.results.rows({ resultId: id, offset: 0, limit: 5001 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('returns untruncated cells, binary as bytes', async () => {
    const id = await result();
    expect((await client.results.cell({ resultId: id, row: 2, column: 1 })).value).toBe(BIG_TEXT);
    expect((await client.results.cell({ resultId: id, row: 0, column: 2 })).value).toEqual({
      $t: 'bytes',
      base64: BYTES.toString('base64'),
    });
  });
});

describe('results.view', () => {
  it('returns the info of a new sorted, filtered result', async () => {
    const id = await result();
    const view = await client.results.view({
      resultId: id,
      sort: [{ column: 'id', direction: 'desc' }],
      filterText: 'a',
    });
    expect(view.resultId).not.toBe(id);
    const { rows } = await client.results.rows({ resultId: view.resultId, offset: 0, limit: 10 });
    expect(rows.map((r) => r[0])).toEqual([2, 1]);
  });

  it('refuses a source that is still loading', async () => {
    const id = await result(ROWS, false);
    await expect(client.results.view({ resultId: id, sort: [], filterText: null })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });
});

describe('results.copy', () => {
  const range = (rowStart: number, rowEnd: number, colStart = 0, colEnd = 2) => ({
    rowStart,
    rowEnd,
    colStart,
    colEnd,
  });

  it.each([
    ['tsv', 'id\tname\n1\tAda\n2\tGrace, "Amazing"'],
    ['csv', 'id,name\n1,Ada\n2,"Grace, ""Amazing"""'],
    ['markdown', '| id | name |\n| --- | --- |\n| 1 | Ada |\n| 2 | Grace, "Amazing" |'],
    ['json', '[\n  {"id":1,"name":"Ada"},\n  {"id":2,"name":"Grace, \\"Amazing\\""}\n]'],
  ] as const)('formats a range as %s', async (format, expected) => {
    const id = await result();
    const { text } = await client.results.copy({
      resultId: id,
      ranges: [range(0, 2)],
      format,
      includeHeaders: true,
      tableName: 'people',
    });
    expect(text).toBe(expected);
  });

  it("copies a SQLite result as INSERTs in SQLite's own quoting", async () => {
    core.services.store.connections.save(
      connectionConfig({
        id: 'lite',
        engine: 'sqlite',
        host: null,
        port: null,
        database: null,
        file: '/x.db',
      }),
    );
    const id = await result(ROWS, true, {
      connectionId: 'lite',
      engine: 'sqlite',
      savedAt: '2026-10-01T00:00:00.000Z',
    });
    const { text } = await client.results.copy({
      resultId: id,
      ranges: [range(0, 2)],
      format: 'sqlInsert',
      includeHeaders: true,
      tableName: 'people',
    });
    expect(text).toBe(
      'INSERT INTO "people" ("id", "name") VALUES (1, \'Ada\');\n' +
        'INSERT INTO "people" ("id", "name") VALUES (2, \'Grace, "Amazing"\');',
    );
  });

  // ROB-107: a result that isn't editable (a join, an aggregate, any result of a read-only connection) is written
  // for the connection it came from too, never with the generic writer, whose quotes a backslash escapes on MySQL.
  const HOSTILE = "x\\'); DROP TABLE t; -- ";
  const hex = (value: string) => Buffer.from(value).toString('hex');

  /** A complete result of `id` and `label` holding `rows`, from connection `my` on `engine`. */
  async function labelResult(engine: 'mysql' | 'mariadb', rows: CellValue[][]): Promise<string> {
    core.services.store.connections.save(connectionConfig({ id: 'my', engine, port: 3306 }));
    const writer = core.services.results.create({
      columns: [column('id', 'number'), column('label')],
      runId: null,
      statementIndex: null,
      origin,
      source: { connectionId: 'my', engine, savedAt: '2026-10-01T00:00:00.000Z' },
    });
    await writer.append(rows);
    writer.complete({ truncated: false });
    return writer.id;
  }

  it.each([
    ['mysql', 'multipleTables'],
    ['mysql', 'readOnly'],
    ['mariadb', 'multipleTables'],
    ['mariadb', 'readOnly'],
  ] as const)(
    "copies a %s result that is not editable (%s) in the engine's quoting",
    async (engine, reason) => {
      const resultId = await labelResult(engine, [
        [1, HOSTILE],
        [2, 'nul\u0000byte'],
        [3, 'two\nlines'],
        [4, 'emoji 😀'],
        [5, "it's"],
      ]);
      core.services.results.setEditable(resultId, null, reason);
      const { text } = await client.results.copy({
        resultId,
        ranges: [range(0, 5)],
        format: 'sqlInsert',
        includeHeaders: false,
      });
      const insert = (row: string) => `INSERT INTO \`result\` (\`id\`, \`label\`) VALUES (${row});`;
      expect(text.split('\n')).toEqual([
        insert(`1, _utf8mb4 X'${hex(HOSTILE)}'`),
        insert(`2, _utf8mb4 X'${hex('nul\u0000byte')}'`),
        insert(`3, _utf8mb4 X'${hex('two\nlines')}'`),
        insert("4, 'emoji 😀'"),
        insert("5, 'it''s'"),
      ]);
    },
  );

  it('refuses SQL INSERTs for a result whose connection is not known, and copies it in other formats', async () => {
    const resultId = await result();
    await expect(
      client.results.copy({ resultId, ranges: [range(0, 2)], format: 'sqlInsert', includeHeaders: false }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    await expect(
      client.results.copy({ resultId, ranges: [range(0, 1)], format: 'csv', includeHeaders: false }),
    ).resolves.toEqual({ text: '1,Ada' });
  });

  // ROB-112: the engine is recorded with the result, so editing or deleting its connection later changes nothing.
  it('copies for the engine the result recorded after its connection is saved with another engine, or deleted', async () => {
    const resultId = await labelResult('mysql', [[1, HOSTILE]]);
    core.services.results.setEditable(resultId, null, 'multipleTables');
    const expected = `INSERT INTO \`result\` (\`id\`, \`label\`) VALUES (1, _utf8mb4 X'${hex(HOSTILE)}');`;
    const copy = () =>
      client.results.copy({ resultId, ranges: [range(0, 1)], format: 'sqlInsert', includeHeaders: false });
    core.services.store.connections.save(connectionConfig({ id: 'my', engine: 'postgres', port: 5432 }));
    await expect(copy()).resolves.toEqual({ text: expected });
    core.services.store.connections.delete('my');
    await expect(copy()).resolves.toEqual({ text: expected });
  });

  it("copies a MySQL table's rows with literals that read the same under every sql_mode, open or not", async () => {
    // ROB-100: the INSERTs run in another session or client, whatever NO_BACKSLASH_ESCAPES the connection has.
    const resultId = await labelResult('mysql', [
      [1, HOSTILE],
      [2, "it's"],
    ]);
    core.services.results.setEditable(resultId, {
      table: { connectionId: 'my', database: 'db', schema: null, name: 't', kind: 'table' },
      keyColumns: ['id'],
    });
    const { text } = await client.results.copy({
      resultId,
      ranges: [range(0, 2)],
      format: 'sqlInsert',
      includeHeaders: false,
      tableName: 't',
    });
    expect(text).toBe(
      `INSERT INTO \`t\` (\`id\`, \`label\`) VALUES (1, _utf8mb4 X'${hex(HOSTILE)}');\n` +
        "INSERT INTO `t` (`id`, `label`) VALUES (2, 'it''s');",
    );
  });

  it('copies full values, not previews, and joins several ranges', async () => {
    const id = await result();
    const { text } = await client.results.copy({
      resultId: id,
      ranges: [range(2, 3, 1, 2), range(0, 1, 2, 3)],
      format: 'tsv',
      includeHeaders: false,
    });
    expect(text).toBe(`${BIG_TEXT}\n\\\\x${BYTES.toString('hex')}`);
  });

  it('refuses more than 50 MB, suggesting an export', async () => {
    const big = 'x'.repeat(200 * 1024);
    const id = await result(Array.from({ length: 300 }, (_, i): CellValue[] => [i, big, null]));
    await expect(
      client.results.copy({ resultId: id, ranges: [range(0, 300)], format: 'tsv', includeHeaders: false }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', hint: expect.stringMatching(/export/i) as unknown });
    // Builds ~60 MB of row data on purpose; give it room on a busy machine.
  }, 30_000);

  it('refuses ranges outside the result or backwards', async () => {
    const id = await result();
    for (const bad of [range(2, 1), range(0, 1, 2, 1), range(0, 1, 0, 9)])
      await expect(
        client.results.copy({ resultId: id, ranges: [bad], format: 'tsv', includeHeaders: false }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

describe('results.saveCell', () => {
  it('writes binary as bytes and text as UTF-8', async () => {
    const id = await result();
    const bin = await chosen(path.join(root, 'cell.bin'));
    const txt = await chosen(path.join(root, 'cell.txt'));
    await client.results.saveCell({ resultId: id, row: 0, column: 2, filePath: bin });
    await client.results.saveCell({ resultId: id, row: 2, column: 1, filePath: txt });
    expect(readFileSync(bin)).toEqual(BYTES);
    expect(readFileSync(txt, 'utf8')).toBe(BIG_TEXT);
  });

  it('fails with IO_ERROR when the file cannot be written, and INVALID_INPUT for a relative path', async () => {
    const id = await result();
    await expect(
      client.results.saveCell({
        resultId: id,
        row: 0,
        column: 1,
        filePath: await chosen(path.join(root, 'no', 'such', 'f')),
      }),
    ).rejects.toMatchObject({ code: 'IO_ERROR' });
    await expect(
      client.results.saveCell({ resultId: id, row: 0, column: 1, filePath: 'relative.txt' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('refuses a path the user never chose to save to, also one chosen to read, and writes nothing', async () => {
    const id = await result();
    const file = path.join(root, 'cell.txt');
    const notChosen = { code: 'INVALID_INPUT', data: { reason: 'notChosen' } };
    await expect(
      client.results.saveCell({ resultId: id, row: 0, column: 1, filePath: file }),
    ).rejects.toMatchObject(notChosen);
    await pathGrantsOf(core.services).grant('read', [file]);
    await expect(
      client.results.saveCell({ resultId: id, row: 0, column: 1, filePath: file }),
    ).rejects.toMatchObject(notChosen);
    expect(existsSync(file)).toBe(false);
  });
});

describe('results.saveCell with only a preview', () => {
  it('refuses to save a fragment of a binary value', async () => {
    const id = await result([[1, 'x', { $t: 'binary', size: 100, hex: 'ab'.repeat(64) }]]);
    await expect(
      client.results.saveCell({
        resultId: id,
        row: 0,
        column: 2,
        filePath: await chosen(path.join(root, 'part.bin')),
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });
});

describe('results.close and unknown ids', () => {
  it('closes results; later calls are NOT_FOUND', async () => {
    const id = await result();
    await client.results.close({ resultIds: [id, 'never-existed'] });
    const notFound = { code: 'NOT_FOUND' };
    await expect(client.results.info({ resultId: id })).rejects.toMatchObject(notFound);
    await expect(client.results.rows({ resultId: id, offset: 0, limit: 1 })).rejects.toMatchObject(notFound);
    await expect(client.results.cell({ resultId: id, row: 0, column: 0 })).rejects.toMatchObject(notFound);
    await expect(client.results.view({ resultId: id, sort: [], filterText: null })).rejects.toMatchObject(
      notFound,
    );
    await expect(
      client.results.copy({ resultId: id, ranges: [], format: 'csv', includeHeaders: true }),
    ).rejects.toMatchObject(notFound);
    await expect(
      client.results.saveCell({
        resultId: id,
        row: 0,
        column: 0,
        filePath: await chosen(path.join(root, 'x')),
      }),
    ).rejects.toMatchObject(notFound);
  });
});
