import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { CsvImportOptions, TableDefinition } from '@suite/contracts';
import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';

import { detectDelimiter, detectEncoding, detectHeader } from '#core/transfer/csv/detect';
import { startImportCsv } from '#core/transfer/csv/import';
import { inferColumnType } from '#core/transfer/csv/infer';
import { csvPreview } from '#core/transfer/csv/preview';
import { setupTransfer } from './setup';

// CSV preview and import (WP 2.5 item 3, acceptance criteria 2, 3 and 7).

describe('detectEncoding', () => {
  it('reads a UTF-8 BOM', () => {
    expect(detectEncoding(Buffer.from([0xef, 0xbb, 0xbf, 0x61]))).toEqual({ encoding: 'utf8', bom: 3 });
  });
  it('reads a UTF-16LE BOM', () => {
    expect(detectEncoding(Buffer.from([0xff, 0xfe, 0x61, 0x00]))).toEqual({ encoding: 'utf16le', bom: 2 });
  });
  it('takes valid UTF-8 without a BOM as UTF-8', () => {
    expect(detectEncoding(Buffer.from('naïve ✓', 'utf8'))).toEqual({ encoding: 'utf8', bom: 0 });
  });
  it('accepts a multi-byte character cut off at the end of the sample', () => {
    const bytes = Buffer.from('ab✓', 'utf8');
    expect(detectEncoding(bytes.subarray(0, bytes.length - 1))).toEqual({ encoding: 'utf8', bom: 0 });
  });
  it('falls back to latin1 for invalid UTF-8', () => {
    expect(detectEncoding(Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x2c, 0x31]))).toEqual({
      encoding: 'latin1',
      bom: 0,
    });
  });
});

describe('detectDelimiter', () => {
  it.each([
    ['a,b,c\n1,2,3\n4,5,6', ','],
    ['a;b;c\n1;2;3\n4;5;6', ';'],
    ['a\tb\tc\n1\t2\t3', '\t'],
    ['a|b|c\n1|2|3', '|'],
    ['"x;y",b\n"1;2",c\n"3;4",d', ','],
    ['a,b;c\n1,2;3\n4,5;6\n7;8', ';'],
  ])('finds the delimiter of %j', (text, delimiter) => {
    expect(detectDelimiter(text, '"')).toBe(delimiter);
  });
});

describe('detectHeader', () => {
  it('sees a header of distinct names over typed values', () => {
    expect(
      detectHeader([
        ['id', 'name'],
        ['1', 'Ann'],
      ]),
    ).toBe(true);
  });
  it('sees no header when the first row looks like data', () => {
    expect(
      detectHeader([
        ['1', 'Ann'],
        ['2', 'Bob'],
      ]),
    ).toBe(false);
  });
  it('sees no header when a name repeats or is empty', () => {
    expect(
      detectHeader([
        ['a', 'a'],
        ['x', 'y'],
      ]),
    ).toBe(false);
    expect(
      detectHeader([
        ['a', ''],
        ['x', 'y'],
      ]),
    ).toBe(false);
  });
});

describe('inferColumnType', () => {
  const cases: [string, (string | null)[], Record<'postgres' | 'mysql' | 'sqlite', string>][] = [
    ['integers', ['1', '-20', null, '300'], { postgres: 'integer', mysql: 'int', sqlite: 'INTEGER' }],
    ['bigints', ['1', '9000000000'], { postgres: 'bigint', mysql: 'bigint', sqlite: 'INTEGER' }],
    ['decimals', ['1.5', '-20.25', '3'], { postgres: 'numeric', mysql: 'decimal(4,2)', sqlite: 'NUMERIC' }],
    ['booleans', ['true', 'FALSE', 'true'], { postgres: 'boolean', mysql: 'tinyint(1)', sqlite: 'BOOLEAN' }],
    ['dates', ['2026-01-31', '1999-12-01'], { postgres: 'date', mysql: 'date', sqlite: 'DATE' }],
    [
      'timestamps',
      ['2026-01-31 10:00:00', '2026-01-31T10:00:00.123'],
      { postgres: 'timestamp', mysql: 'datetime(3)', sqlite: 'DATETIME' },
    ],
    [
      'zoned timestamps',
      ['2026-01-31T10:00:00Z'],
      { postgres: 'timestamptz', mysql: 'datetime', sqlite: 'DATETIME' },
    ],
    ['JSON', ['{"a":1}', '[1,2]'], { postgres: 'jsonb', mysql: 'json', sqlite: 'JSON' }],
    ['mixed', ['1', 'two'], { postgres: 'text', mysql: 'text', sqlite: 'TEXT' }],
    ['leading zeros', ['007', '12'], { postgres: 'text', mysql: 'text', sqlite: 'TEXT' }],
    ['nothing but NULLs', [null, null], { postgres: 'text', mysql: 'text', sqlite: 'TEXT' }],
    ['invalid dates', ['2026-02-31'], { postgres: 'text', mysql: 'text', sqlite: 'TEXT' }],
  ];
  for (const [name, values, expected] of cases)
    for (const engine of ['postgres', 'mysql', 'sqlite'] as const)
      it(`infers ${name} for ${engine}`, () => {
        expect(inferColumnType(values, engine)).toBe(expected[engine]);
      });

  it('treats mariadb like mysql', () => {
    expect(inferColumnType(['1'], 'mariadb')).toBe('int');
  });
});

describe('csvPreview', () => {
  it('detects encoding, delimiter and header, returns 100 rows and estimates the rest', async () => {
    const { dir } = setupTransfer();
    const file = path.join(dir, 'people.csv');
    const lines = ['id;name;joined'];
    for (let i = 1; i <= 150; i++)
      lines.push(`${i};Person ${i};2026-01-${String((i % 28) + 1).padStart(2, '0')}`);
    writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(lines.join('\n'))]));
    const preview = await csvPreview(file, {}, 'postgres');
    expect(preview).toMatchObject({
      encoding: 'utf8',
      delimiter: ';',
      header: true,
      columns: ['id', 'name', 'joined'],
      inferred: [
        { name: 'id', dataType: 'integer' },
        { name: 'name', dataType: 'text' },
        { name: 'joined', dataType: 'date' },
      ],
    });
    expect(preview.sample).toHaveLength(100);
    expect(preview.sample[0]).toEqual(['1', 'Person 1', '2026-01-02']);
    expect(preview.rowEstimate).toBeGreaterThan(135);
    expect(preview.rowEstimate).toBeLessThan(165);
  });

  it('honours given options and names columns without a header', async () => {
    const { dir } = setupTransfer();
    const file = path.join(dir, 'plain.csv');
    writeFileSync(file, Buffer.from('caf\xe9|1\nth\xe9|2\n', 'latin1'));
    const preview = await csvPreview(file, { header: false }, 'sqlite');
    expect(preview).toMatchObject({
      encoding: 'latin1',
      delimiter: '|',
      header: false,
      columns: ['column1', 'column2'],
      sample: [
        ['café', '1'],
        ['thé', '2'],
      ],
    });
  });

  it('fails with IO_ERROR for a missing file', async () => {
    const { dir } = setupTransfer();
    await expect(csvPreview(path.join(dir, 'missing.csv'), {}, 'postgres')).rejects.toMatchObject({
      code: 'IO_ERROR',
    });
  });
});

const OPTIONS: CsvImportOptions = {
  encoding: 'auto',
  delimiter: 'auto',
  quote: '"',
  header: 'auto',
  nullText: '',
  emptyAsNull: false,
  trim: false,
  useTransaction: true,
  onError: 'abort',
  batchRows: 500,
};

const PEOPLE_TABLE =
  'CREATE TABLE people (id INTEGER PRIMARY KEY, name TEXT NOT NULL, note TEXT, extra TEXT);';
const peopleRef = {
  connectionId: 'conn-1',
  database: null,
  schema: null,
  name: 'people',
  kind: 'table' as const,
};

function rowsOf(dbFile: string, sql: string): unknown[] {
  const db = new Database(dbFile, { readonly: true });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

describe('startImportCsv', () => {
  it('imports into an existing table through the mapping, skipping unmapped columns', async () => {
    const t = setupTransfer({ init: PEOPLE_TABLE });
    const file = path.join(t.dir, 'in.csv');
    writeFileSync(file, 'name,ignored,id,note\nAnn,x,1,"a ""quoted""\nnote"\nBob,y,2,\nCé,z,3,""\n');
    const started = await startImportCsv(
      t.core.services,
      {
        filePath: file,
        target: { kind: 'existing', ref: peopleRef },
        mapping: [
          { source: 0, target: 'name' },
          { source: 2, target: 'id' },
          { source: 3, target: 'note' },
        ],
        options: OPTIONS,
      },
      t.origin,
    );
    if (!('jobId' in started)) throw new Error('expected a job');
    const done = await t.finished(started.jobId);
    expect(done).toMatchObject({ status: 'ok', error: null });
    expect(done.summary).toContain('3 rows');
    expect(rowsOf(t.dbFile, 'SELECT * FROM people ORDER BY id')).toEqual([
      { id: 1, name: 'Ann', note: 'a "quoted"\nnote', extra: null },
      { id: 2, name: 'Bob', note: null, extra: null },
      { id: 3, name: 'Cé', note: '', extra: null },
    ]);
    expect(t.core.services.jobs.list()[0]).toMatchObject({ processed: 3, unit: 'rows' });
  });

  it('creates a new table through structure first, in the connection the window has open', async () => {
    const t = setupTransfer();
    await t.core.services.connections.open('conn-1', t.origin);
    const file = path.join(t.dir, 'in.csv');
    writeFileSync(file, 'n,label\n1,one\n2,two\n');
    const table: TableDefinition = {
      database: null,
      schema: null,
      name: 'fresh',
      columns: [
        {
          name: 'n',
          dataType: 'INTEGER',
          nullable: false,
          default: { kind: 'none' },
          autoIncrement: false,
          comment: null,
          collation: null,
        },
        {
          name: 'label',
          dataType: 'TEXT',
          nullable: true,
          default: { kind: 'none' },
          autoIncrement: false,
          comment: null,
          collation: null,
        },
      ],
      primaryKey: ['n'],
      indexes: [],
      foreignKeys: [],
      checks: [],
      uniques: [],
      comment: null,
      options: {},
    };
    const started = await startImportCsv(
      t.core.services,
      {
        filePath: file,
        target: { kind: 'new', table },
        mapping: [
          { source: 0, target: 'n' },
          { source: 1, target: 'label' },
        ],
        options: OPTIONS,
      },
      t.origin,
    );
    if (!('jobId' in started)) throw new Error('expected a job');
    expect((await t.finished(started.jobId)).status).toBe('ok');
    expect(rowsOf(t.dbFile, 'SELECT * FROM fresh ORDER BY n')).toEqual([
      { n: 1, label: 'one' },
      { n: 2, label: 'two' },
    ]);
  });

  it('creates a new table in the connection the target names, opening it first', async () => {
    const t = setupTransfer();
    const file = path.join(t.dir, 'in.csv');
    writeFileSync(file, 'n,label\n1,one\n2,two\n');
    const table: TableDefinition = {
      database: null,
      schema: null,
      name: 'fresh',
      columns: [
        {
          name: 'n',
          dataType: 'INTEGER',
          nullable: false,
          default: { kind: 'none' },
          autoIncrement: false,
          comment: null,
          collation: null,
        },
        {
          name: 'label',
          dataType: 'TEXT',
          nullable: true,
          default: { kind: 'none' },
          autoIncrement: false,
          comment: null,
          collation: null,
        },
      ],
      primaryKey: ['n'],
      indexes: [],
      foreignKeys: [],
      checks: [],
      uniques: [],
      comment: null,
      options: {},
    };
    const started = await startImportCsv(
      t.core.services,
      {
        filePath: file,
        target: { kind: 'new', table, connectionId: 'conn-1' },
        mapping: [
          { source: 0, target: 'n' },
          { source: 1, target: 'label' },
        ],
        options: OPTIONS,
      },
      t.origin,
    );
    if (!('jobId' in started)) throw new Error('expected a job');
    expect((await t.finished(started.jobId)).status).toBe('ok');
    expect(rowsOf(t.dbFile, 'SELECT * FROM fresh ORDER BY n')).toEqual([
      { n: 1, label: 'one' },
      { n: 2, label: 'two' },
    ]);
  });

  it("refuses to run DDL the gate never saw: the job's session writes it differently (ROB-100)", async () => {
    const t = setupTransfer();
    const file = path.join(t.dir, 'in.csv');
    writeFileSync(file, 'n\n1\n');
    const table: TableDefinition = {
      database: null,
      schema: null,
      name: 'fresh',
      columns: [
        {
          name: 'n',
          dataType: 'INTEGER',
          nullable: true,
          default: { kind: 'none' },
          autoIncrement: false,
          comment: null,
          collation: null,
        },
      ],
      primaryKey: null,
      indexes: [],
      foreignKeys: [],
      checks: [],
      uniques: [],
      comment: null,
      options: {},
    };
    await t.core.services.connections.open('conn-1', t.origin);
    // Meta writes the plan the gate checks; the job's session reads literals another way (MySQL's sql_mode, say).
    const { connections } = t.core.services;
    const real = connections.dialect.bind(connections);
    vi.spyOn(connections, 'dialect').mockImplementation((id) => {
      const dialect = real(id);
      return {
        ...dialect,
        structure: async (op, current) => {
          const written = await dialect.structure(op, current);
          return { ...written, statements: written.statements.map((sql) => `${sql} /* meta */`) };
        },
      };
    });
    const check = vi.spyOn(t.core.services.safety, 'check');
    const started = await startImportCsv(
      t.core.services,
      {
        filePath: file,
        target: { kind: 'new', table, connectionId: 'conn-1' },
        mapping: [{ source: 0, target: 'n' }],
        options: OPTIONS,
      },
      t.origin,
    );
    if (!('jobId' in started)) throw new Error('expected a job');
    expect(check.mock.calls[0]?.[0].statements[0]?.sql).toMatch(/ \/\* meta \*\/$/);
    expect(await t.finished(started.jobId)).toMatchObject({
      status: 'error',
      error: { code: 'QUERY_ERROR', retryable: true },
    });
    expect(rowsOf(t.dbFile, "SELECT name FROM sqlite_master WHERE name = 'fresh'")).toEqual([]);
  });

  it('batches rows into multi-row INSERTs, capped by batchRows and statement size', async () => {
    const t = setupTransfer({ init: PEOPLE_TABLE });
    const inserts: string[] = [];
    t.client.on('console.entry', (entry) => {
      if (entry.sql.startsWith('INSERT')) inserts.push(entry.sql);
    });
    const file = path.join(t.dir, 'in.csv');
    const big = 'x'.repeat(700_000);
    writeFileSync(file, `id,name\n1,a\n2,b\n3,c\n4,d\n5,e\n6,${big}\n7,${big}\n8,${big}\n`);
    const started = await startImportCsv(
      t.core.services,
      {
        filePath: file,
        target: { kind: 'existing', ref: peopleRef },
        mapping: [
          { source: 0, target: 'id' },
          { source: 1, target: 'name' },
        ],
        options: { ...OPTIONS, batchRows: 2 },
      },
      t.origin,
    );
    if (!('jobId' in started)) throw new Error('expected a job');
    expect((await t.finished(started.jobId)).status).toBe('ok');
    expect(rowsOf(t.dbFile, 'SELECT count(*) AS n FROM people')).toEqual([{ n: 8 }]);
    // Batches of 2: [1,2] [3,4] [5,6]; rows 7 and 8 (700 KB each) don't fit one 1 MiB statement: [7] [8].
    await vi.waitFor(() => expect(inserts).toHaveLength(5));
  });

  it("onError 'abort' with a transaction leaves the table unchanged", async () => {
    const t = setupTransfer({ init: `${PEOPLE_TABLE} INSERT INTO people (id, name) VALUES (100, 'kept');` });
    const file = path.join(t.dir, 'in.csv');
    writeFileSync(file, 'id,name\n1,ok\n2,\\N\n3,also ok\n');
    const started = await startImportCsv(
      t.core.services,
      {
        filePath: file,
        target: { kind: 'existing', ref: peopleRef },
        mapping: [
          { source: 0, target: 'id' },
          { source: 1, target: 'name' },
        ],
        options: { ...OPTIONS, nullText: '\\N', batchRows: 1 },
      },
      t.origin,
    );
    if (!('jobId' in started)) throw new Error('expected a job');
    const done = await t.finished(started.jobId);
    expect(done).toMatchObject({ status: 'error', error: { code: 'QUERY_ERROR' } });
    expect(rowsOf(t.dbFile, 'SELECT id, name FROM people')).toEqual([{ id: 100, name: 'kept' }]);
    expect(existsSync(`${file}.errors.csv`)).toBe(false);
  });

  it("onError 'skip' imports the good rows and writes the bad ones to <file>.errors.csv", async () => {
    const t = setupTransfer({ init: PEOPLE_TABLE });
    const file = path.join(t.dir, 'in.csv');
    writeFileSync(file, 'id,name\n1,ok\n2,\\N\n3,also ok\n4\n5,fine\n');
    const started = await startImportCsv(
      t.core.services,
      {
        filePath: file,
        target: { kind: 'existing', ref: peopleRef },
        mapping: [
          { source: 0, target: 'id' },
          { source: 1, target: 'name' },
        ],
        options: { ...OPTIONS, nullText: '\\N', onError: 'skip' },
      },
      t.origin,
    );
    if (!('jobId' in started)) throw new Error('expected a job');
    const done = await t.finished(started.jobId);
    expect(done.status).toBe('ok');
    expect(done.summary).toContain('3 rows');
    expect(done.summary).toContain('2 skipped');
    expect(rowsOf(t.dbFile, 'SELECT id FROM people ORDER BY id')).toEqual([{ id: 1 }, { id: 3 }, { id: 5 }]);
    const errors = readFileSync(`${file}.errors.csv`, 'utf8').trimEnd().split('\n');
    expect(errors[0]).toBe('line,error,id,name');
    expect(errors[1]).toMatch(/^3,.*NOT NULL.*,2,\\N$/);
    expect(errors[2]).toMatch(/^5,.*2 columns.*,4$/);
  });

  it('stops within 2 s on cancel, rolling the transaction back and leaving no files', async () => {
    const t = setupTransfer({ init: PEOPLE_TABLE });
    const file = path.join(t.dir, 'big.csv');
    const lines = ['id,name'];
    for (let i = 1; i <= 200_000; i++) lines.push(`${i},name ${i}`);
    writeFileSync(file, `${lines.join('\n')}\n`);
    const started = await startImportCsv(
      t.core.services,
      {
        filePath: file,
        target: { kind: 'existing', ref: peopleRef },
        mapping: [
          { source: 0, target: 'id' },
          { source: 1, target: 'name' },
        ],
        options: { ...OPTIONS, batchRows: 100, onError: 'skip' },
      },
      t.origin,
    );
    if (!('jobId' in started)) throw new Error('expected a job');
    await vi.waitFor(() => expect(t.core.services.jobs.list()[0]?.processed).toBeGreaterThan(0), {
      timeout: 10_000,
    });
    const at = Date.now();
    t.core.services.jobs.cancel(started.jobId);
    expect((await t.finished(started.jobId)).status).toBe('cancelled');
    expect(Date.now() - at).toBeLessThan(2000);
    await vi.waitFor(() => expect(rowsOf(t.dbFile, 'SELECT count(*) AS n FROM people')).toEqual([{ n: 0 }]));
    expect(existsSync(`${file}.errors.csv`)).toBe(false);
    expect(readdirSync(t.dir).filter((f) => f.endsWith('.part'))).toEqual([]);
  }, 30_000);

  it('asks for confirmation on production and runs with the token', async () => {
    const t = setupTransfer({ init: PEOPLE_TABLE, config: { environment: 'production' } });
    const file = path.join(t.dir, 'in.csv');
    writeFileSync(file, 'id,name\n1,a\n');
    const params = {
      filePath: file,
      target: { kind: 'existing' as const, ref: peopleRef },
      mapping: [
        { source: 0, target: 'id' },
        { source: 1, target: 'name' },
      ],
      options: OPTIONS,
    };
    const first = await startImportCsv(t.core.services, params, t.origin);
    if (!('status' in first)) throw new Error('expected a confirmation');
    expect(first).toMatchObject({
      status: 'needsConfirmation',
      environment: 'production',
      connectionName: 'Local',
    });
    expect(first.statements[0]?.sql).toMatch(/^INSERT INTO "people" \("id", "name"\)/);
    const second = await startImportCsv(
      t.core.services,
      { ...params, confirmationToken: first.token },
      t.origin,
    );
    if (!('jobId' in second)) throw new Error('expected a job');
    expect((await t.finished(second.jobId)).status).toBe('ok');
    await expect(
      startImportCsv(t.core.services, { ...params, confirmationToken: first.token }, t.origin),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });
  });

  it('is rejected at the readOnly level', async () => {
    const t = setupTransfer({ init: PEOPLE_TABLE, config: { safeMode: 'readOnly' } });
    const file = path.join(t.dir, 'in.csv');
    writeFileSync(file, 'id,name\n1,a\n');
    await expect(
      startImportCsv(
        t.core.services,
        {
          filePath: file,
          target: { kind: 'existing', ref: peopleRef },
          mapping: [{ source: 0, target: 'id' }],
          options: OPTIONS,
        },
        t.origin,
      ),
    ).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
  });

  // WP 5.6 (plan §2.6, review focus 5): skipping bad rows inside one transaction needs savepoints, which Amazon
  // Redshift lacks. Here the SQLite connection reports savepoints: false.
  describe('on an engine without savepoints', () => {
    const withoutSavepoints = (t: ReturnType<typeof setupTransfer>) => {
      const { connections } = t.core.services;
      const info = connections.info.bind(connections);
      vi.spyOn(connections, 'info').mockImplementation((id) => {
        const found = info(id);
        return found && { ...found, capabilities: { ...found.capabilities, savepoints: false } };
      });
    };
    const importPeople = (
      t: ReturnType<typeof setupTransfer>,
      file: string,
      options: Partial<CsvImportOptions>,
    ) =>
      startImportCsv(
        t.core.services,
        {
          filePath: file,
          target: { kind: 'existing', ref: peopleRef },
          mapping: [
            { source: 0, target: 'id' },
            { source: 1, target: 'name' },
          ],
          options: { ...OPTIONS, nullText: '\\N', ...options },
        },
        t.origin,
      );

    it('refuses to skip bad rows inside one transaction, before any statement runs', async () => {
      const t = setupTransfer({ init: PEOPLE_TABLE });
      withoutSavepoints(t);
      const file = path.join(t.dir, 'in.csv');
      writeFileSync(file, 'id,name\n1,ok\n2,\\N\n');
      const check = vi.spyOn(t.core.services.safety, 'check');
      await expect(importPeople(t, file, { onError: 'skip', useTransaction: true })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        message:
          "SQLite has no savepoints, so bad rows can't be skipped inside one transaction. Import without a transaction, or stop at the first bad row.",
      });
      expect(check).not.toHaveBeenCalled();
      expect(t.core.services.jobs.list()).toEqual([]);
      expect(rowsOf(t.dbFile, 'SELECT id FROM people')).toEqual([]);
    });

    it('skips bad rows without a transaction, and stops at the first bad row inside one', async () => {
      const t = setupTransfer({ init: PEOPLE_TABLE });
      withoutSavepoints(t);
      const file = path.join(t.dir, 'in.csv');
      writeFileSync(file, 'id,name\n1,ok\n2,\\N\n3,fine\n');
      const skipped = await importPeople(t, file, { onError: 'skip', useTransaction: false });
      if (!('jobId' in skipped)) throw new Error('expected a job');
      expect(await t.finished(skipped.jobId)).toMatchObject({ status: 'ok' });
      expect(rowsOf(t.dbFile, 'SELECT id FROM people ORDER BY id')).toEqual([{ id: 1 }, { id: 3 }]);
      const aborted = await importPeople(t, file, { onError: 'abort', useTransaction: true, batchRows: 1 });
      if (!('jobId' in aborted)) throw new Error('expected a job');
      expect(await t.finished(aborted.jobId)).toMatchObject({ status: 'error' });
    });
  });

  // WP 5.5 PR 6 (plan §2.12): an engine without transactions (ClickHouse) can't undo an import as a whole.
  it('refuses one transaction on an engine without transactions, before reading the file', async () => {
    const t = setupTransfer({ init: PEOPLE_TABLE });
    const { drivers } = t.core.services;
    const real = drivers.get.bind(drivers);
    vi.spyOn(drivers, 'get').mockImplementation((engine) => {
      const descriptor = real(engine);
      const capabilities = { ...descriptor.info.capabilities, transactions: false };
      return { ...descriptor, info: { ...descriptor.info, capabilities } };
    });
    const params = (useTransaction: boolean, file: string) => ({
      filePath: file,
      target: { kind: 'existing' as const, ref: peopleRef },
      mapping: [
        { source: 0, target: 'id' },
        { source: 1, target: 'name' },
      ],
      options: { ...OPTIONS, useTransaction },
    });
    await expect(
      startImportCsv(t.core.services, params(true, path.join(t.dir, 'missing.csv')), t.origin),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message:
        "SQLite has no transactions, so an import can't be undone as a whole. Import without a transaction.",
    });
    const file = path.join(t.dir, 'in.csv');
    writeFileSync(file, 'id,name\n1,Ada\n');
    const started = await startImportCsv(t.core.services, params(false, file), t.origin);
    if (!('jobId' in started)) throw new Error('expected a job');
    expect(await t.finished(started.jobId)).toMatchObject({ status: 'ok' });
  });

  it('rejects a mapping to a column the table does not have', async () => {
    const t = setupTransfer({ init: PEOPLE_TABLE });
    const file = path.join(t.dir, 'in.csv');
    writeFileSync(file, 'id\n1\n');
    await expect(
      startImportCsv(
        t.core.services,
        {
          filePath: file,
          target: { kind: 'existing', ref: peopleRef },
          mapping: [{ source: 0, target: 'nope' }],
          options: OPTIONS,
        },
        t.origin,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});
