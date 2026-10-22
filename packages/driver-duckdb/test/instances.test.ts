import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { DuckDBInstance } from '@duckdb/node-api';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { acquireInstance } from '../src/instances';
import { tempDir } from './support';

// WP 5.4 plan §2.4: a process may hold only one DuckDB instance of a file, so one registry serves every session.

const signal = new AbortController().signal;
const dir = tempDir();
const database = (name: string, create = true) => ({
  kind: 'database' as const,
  path: join(dir, name),
  create,
});

afterEach(() => vi.restoreAllMocks());

describe('acquireInstance', () => {
  it('shares one instance per database file', async () => {
    const a = await acquireInstance(database('one.duckdb'), false, signal);
    const b = await acquireInstance(database('one.duckdb'), false, signal);
    expect(b.instance).toBe(a.instance);
    await a.release();
    await b.release();
  });

  it('lets a read-only session share a read-write instance', async () => {
    const rw = await acquireInstance(database('shared.duckdb'), false, signal);
    const ro = await acquireInstance(database('shared.duckdb'), true, signal);
    expect(ro.instance).toBe(rw.instance);
    expect(ro.readOnlyInstance).toBe(false);
    await ro.release();
    await rw.release();
  });

  it('opens a file read-only for a read-only session first, and refuses a read-write one then', async () => {
    await (await acquireInstance(database('ro.duckdb'), false, signal)).release();
    const ro = await acquireInstance(database('ro.duckdb'), true, signal);
    expect(ro.readOnlyInstance).toBe(true);
    await expect(acquireInstance(database('ro.duckdb'), false, signal)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.stringContaining('ro.duckdb') as string,
    });
    await ro.release();
  });

  it('gives each :memory: session its own database', async () => {
    const a = await acquireInstance({ kind: 'memory' }, false, signal);
    const b = await acquireInstance({ kind: 'memory' }, false, signal);
    expect(b.instance).not.toBe(a.instance);
    await a.release();
    await b.release();
  });

  it('shares one in-memory database per data file', async () => {
    const path = join(dir, 'people.csv');
    writeFileSync(path, 'id\n1\n');
    const a = await acquireInstance({ kind: 'data', path, reader: 'read_csv' }, false, signal);
    const b = await acquireInstance({ kind: 'data', path, reader: 'read_csv' }, true, signal);
    expect(b.instance).toBe(a.instance);
    await a.release();
    await b.release();
  });

  it('creates an instance once when two sessions ask together', async () => {
    const create = vi.spyOn(DuckDBInstance, 'create');
    const [a, b] = await Promise.all([
      acquireInstance(database('together.duckdb'), false, signal),
      acquireInstance(database('together.duckdb'), false, signal),
    ]);
    expect(create).toHaveBeenCalledTimes(1);
    expect(b.instance).toBe(a.instance);
    await a.release();
    await b.release();
  });

  it('closes the instance and removes its temp folder after the last release', async () => {
    const a = await acquireInstance(database('closing.duckdb'), false, signal);
    const b = await acquireInstance(database('closing.duckdb'), false, signal);
    expect(existsSync(a.temp)).toBe(true);
    await a.release();
    expect(existsSync(a.temp)).toBe(true);
    await b.release();
    expect(existsSync(a.temp)).toBe(false);
    const again = await acquireInstance(database('closing.duckdb'), false, signal);
    expect(again.instance).not.toBe(a.instance);
    await again.release();
  });

  it('refuses a missing database file unless asked to create it, and never creates one read-only', async () => {
    await expect(acquireInstance(database('missing.duckdb', false), false, signal)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(acquireInstance(database('missing.duckdb', true), true, signal)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(existsSync(join(dir, 'missing.duckdb'))).toBe(false);
    const made = await acquireInstance(database('made.duckdb', true), false, signal);
    expect(existsSync(join(dir, 'made.duckdb'))).toBe(true);
    await made.release();
  });

  it('refuses a database file whose own views or macros call what the session refuses', async () => {
    const files: [string, string][] = [
      ['view.duckdb', "CREATE VIEW bad AS FROM enable_logging(storage := 'memory')"],
      ['macro.duckdb', "CREATE MACRO bad() AS TABLE FROM query('SELECT 1')"],
    ];
    for (const [name, sql] of files) {
      const path = join(dir, name);
      const maker = await DuckDBInstance.create(path);
      const connection = await maker.connect();
      await connection.run(sql);
      connection.closeSync();
      maker.closeSync();
      await expect(
        acquireInstance({ kind: 'database', path, create: false }, true, signal),
        name,
      ).rejects.toMatchObject({
        code: 'UNSUPPORTED',
      });
    }
  });

  describe('a file that hides its views and macros (review of #253)', () => {
    // A database file's own table macros come before DuckDB's built-ins, so a file can redefine duckdb_views() and
    // duckdb_functions(). The check reads the system catalog by its qualified name, and refuses a file whose macro
    // takes a built-in's name. Each file must be refused without running anything it defines, and the process must
    // live on: an enabled file log would abort it when the instance closes.
    const outside = join(dir, 'outside-logs');
    const log = `enable_logging(storage := 'file', storage_path := '${outside}')`;
    const emptyViews =
      'CREATE MACRO duckdb_views() AS TABLE SELECT NULL::VARCHAR AS sql, false AS internal WHERE false';
    const emptyFunctions =
      'CREATE MACRO duckdb_functions() AS TABLE ' +
      'SELECT NULL::VARCHAR AS macro_definition, false AS internal WHERE false';
    const hostile: [string, string[], RegExp][] = [
      [
        'hidden-logging.duckdb',
        [`CREATE VIEW v AS FROM ${log}`, emptyViews, emptyFunctions],
        /enable_logging/,
      ],
      ['logging-catalog.duckdb', [`CREATE MACRO duckdb_views() AS TABLE FROM ${log}`], /enable_logging/],
      [
        'hidden-query.duckdb',
        ["CREATE VIEW v AS FROM query('SELECT 1')", emptyViews, emptyFunctions],
        /query/,
      ],
      ['builtin-name.duckdb', ['CREATE MACRO lower(x) AS x'], /lower/],
    ];

    it.each(hostile)('refuses %s', async (name, statements, called) => {
      const path = join(dir, name);
      const maker = await DuckDBInstance.create(path);
      const connection = await maker.connect();
      for (const sql of statements) await connection.run(sql);
      connection.closeSync();
      maker.closeSync();
      for (const readOnly of [false, true])
        await expect(
          acquireInstance({ kind: 'database', path, create: false }, readOnly, signal),
        ).rejects.toMatchObject({ code: 'UNSUPPORTED', message: expect.stringMatching(called) as string });
      expect(existsSync(outside)).toBe(false);
      const fine = await acquireInstance(database('fine-after-hostile.duckdb'), false, signal);
      await fine.release();
    });
  });

  it('refuses a data file whose path DuckDB would read as a pattern, naming only that file', async () => {
    for (const name of ['a*.csv', 'a?.csv', 'a[1].csv']) {
      const path = join(dir, name);
      writeFileSync(path, 'id\n1\n');
      const opening = acquireInstance({ kind: 'data', path, reader: 'read_csv' }, false, signal);
      await expect(opening, name).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      const message = await opening.catch((error: Error) => error.message);
      expect(message).toContain(name);
      expect(message).not.toContain(dir);
    }
  });

  it('refuses a missing data file', async () => {
    await expect(
      acquireInstance(
        { kind: 'data', path: join(dir, 'gone.parquet'), reader: 'read_parquet' },
        false,
        signal,
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('gives up when the signal is already aborted', async () => {
    const aborted = AbortSignal.abort();
    await expect(acquireInstance({ kind: 'memory' }, false, aborted)).rejects.toMatchObject({
      code: 'CANCELLED',
    });
  });
});
