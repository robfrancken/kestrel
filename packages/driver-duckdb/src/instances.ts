import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { suiteError } from '@suite/contracts';
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';

import { duckdbError } from './errors';
import { INSTANCE_CONFIG, setupStatements } from './lockdown';
import { refusedCallIn } from './refused';
import type { Target } from './target';

// One DuckDB instance per file in the process (WP 5.4 plan §2.2, §2.4): two instances of one file would be two buffer
// managers on it. Sessions lease an instance and connect to it; the last release checkpoints and closes it. Every
// instance is locked down before its first lease (lockdown.ts). `:memory:` gives each session its own database.

export interface InstanceLease {
  readonly instance: DuckDBInstance;
  /** The instance was opened read-only: a read-write session can't share it. */
  readonly readOnlyInstance: boolean;
  /** The instance's own temp folder, for spilling; removed when it closes. */
  readonly temp: string;
  /** Gives the lease back; the last one closes the instance. Calling it again does nothing. */
  release(): Promise<void>;
}

interface Opened {
  instance: DuckDBInstance;
  temp: string;
}

interface Entry {
  readonly key: string | null;
  readonly readOnly: boolean;
  readonly opened: Promise<Opened>;
  leases: number;
}

const registry = new Map<string, Entry>();
/** Instances still closing, by key: a new lease waits, so a file never has two instances at once. */
const closing = new Map<string, Promise<void>>();

const keyOf = (target: Target): string | null =>
  target.kind === 'memory' ? null : `${target.kind}:${target.path}`;

const cancelled = () => suiteError('CANCELLED', 'Opening the DuckDB database was cancelled');

const nameOf = (path: string): string => path.split(/[\\/]/).pop() ?? path;

/** Whether `path` exists; IO_ERROR for anything but its absence. */
async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw suiteError('IO_ERROR', `Cannot read ${nameOf(path)}`);
  }
}

/** The characters DuckDB's readers take as a glob pattern in a path. */
const GLOB_CHARACTERS = /[*?[]/;

async function open(target: Target, readOnly: boolean): Promise<Opened> {
  // A pattern would read every matching file, and DuckDB's error names a sibling's full path (review of #253).
  if (target.kind === 'data' && GLOB_CHARACTERS.test(target.path))
    throw suiteError(
      'INVALID_INPUT',
      `${nameOf(target.path)} can't be opened: DuckDB reads *, ? and [ in a file's path as a pattern.`,
      { hint: 'Rename the file, or the folder it is in, without those characters.' },
    );
  if (target.kind !== 'memory' && !(await exists(target.path))) {
    const creates = target.kind === 'database' && target.create && !readOnly;
    if (!creates) throw suiteError('NOT_FOUND', `${nameOf(target.path)} does not exist`);
  }
  const temp = await mkdtemp(join(tmpdir(), 'suite-duckdb-'));
  let instance: DuckDBInstance | null = null;
  try {
    instance = await DuckDBInstance.create(target.kind === 'database' ? target.path : ':memory:', {
      ...INSTANCE_CONFIG,
      temp_directory: temp,
      ...(target.kind === 'database' ? { access_mode: readOnly ? 'READ_ONLY' : 'READ_WRITE' } : {}),
    });
    const setup = await instance.connect();
    try {
      for (const sql of setupStatements(target)) await setup.run(sql);
      if (target.kind === 'database') await refuseStoredCalls(setup, nameOf(target.path));
    } finally {
      setup.closeSync();
    }
    return { instance, temp };
  } catch (error) {
    instance?.closeSync();
    await rm(temp, { recursive: true, force: true });
    throw duckdbError(error, null);
  }
}

/**
 * A database file's own views and macros run inside statements the session can't see into, so a file whose views or
 * macros call a refused function (refused.ts) doesn't open.
 *
 * The file's own macros come before DuckDB's built-ins (review of #253): a file could redefine duckdb_views() to hide
 * its views, or to run a refused call when this check reads it. So every catalog function here is the system
 * catalog's, by its qualified name; the rows are the opened database's, by name, since a file can't be trusted to mark
 * its own objects `internal`; and a file whose macro takes a built-in's name doesn't open at all.
 */
async function refuseStoredCalls(connection: DuckDBConnection, file: string): Promise<void> {
  const [[database]] = (
    await connection.runAndReadAll('SELECT system.main.current_database()')
  ).getRowsJson() as [[string]];
  const reader = await connection.runAndReadAll(
    `SELECT sql AS text FROM system.main.duckdb_views() WHERE database_name = $1
     UNION ALL SELECT macro_definition FROM system.main.duckdb_functions()
     WHERE database_name = $1 AND macro_definition IS NOT NULL`,
    [database],
  );
  for (const [text] of reader.getRowsJson()) {
    const called = typeof text === 'string' ? refusedCallIn(text) : null;
    if (called !== null)
      throw suiteError(
        'UNSUPPORTED',
        `${file} has a view or macro that calls ${called}(), which isn't allowed here: it changes the whole database, prints outside the session, or runs SQL from text.`,
      );
  }
  const shadows = await connection.runAndReadAll(
    `SELECT DISTINCT function_name FROM system.main.duckdb_functions()
     WHERE database_name = $1 AND lower(function_name) IN (
       SELECT lower(function_name) FROM system.main.duckdb_functions() WHERE database_name = 'system')
     ORDER BY function_name`,
    [database],
  );
  const [shadowed] = shadows.getRowsJson().map(([name]) => (typeof name === 'string' ? name : ''));
  if (shadowed !== undefined)
    throw suiteError(
      'UNSUPPORTED',
      `${file} has a macro named ${shadowed}, like one of DuckDB's own functions, which isn't allowed here: it would take the built-in's place.`,
    );
}

async function close(entry: Entry, { instance, temp }: Opened): Promise<void> {
  try {
    if (!entry.readOnly && entry.key?.startsWith('database:')) {
      // Checkpoint off the event loop first, so closing doesn't write the WAL on it.
      const connection = await instance.connect();
      try {
        await connection.run('CHECKPOINT');
      } finally {
        connection.closeSync();
      }
    }
  } catch {
    // Closing writes what is left.
  } finally {
    instance.closeSync();
    await rm(temp, { recursive: true, force: true });
  }
}

/**
 * A lease on the instance for `target`: the one the process holds, or a new, locked-down one. The first lease of a
 * database file decides its mode. A read-only session then shares a read-write instance (the session refuses its
 * writes), while a read-write session on a read-only one is refused with INVALID_INPUT.
 */
export async function acquireInstance(
  target: Target,
  readOnly: boolean,
  signal: AbortSignal,
): Promise<InstanceLease> {
  if (signal.aborted) throw cancelled();
  const key = keyOf(target);
  let entry = key === null ? undefined : registry.get(key);
  const pending = key === null || entry ? undefined : closing.get(key);
  if (pending) {
    await pending;
    return acquireInstance(target, readOnly, signal);
  }
  if (entry) {
    if (entry.readOnly && !readOnly)
      throw suiteError(
        'INVALID_INPUT',
        `${nameOf(key?.slice(key.indexOf(':') + 1) ?? '')} is open read-only in another connection. Close it there first.`,
      );
    entry.leases++;
  } else {
    const opensReadOnly = target.kind === 'database' && readOnly;
    entry = { key, readOnly: opensReadOnly, opened: open(target, opensReadOnly), leases: 1 };
    if (key !== null) {
      registry.set(key, entry);
      const added = entry;
      added.opened.catch(() => {
        if (registry.get(key) === added) registry.delete(key);
      });
    }
  }
  const held = entry;
  let opened: Opened;
  try {
    opened = await held.opened;
  } catch (error) {
    held.leases--;
    throw duckdbError(error, null);
  }
  let released = false;
  const release = async (): Promise<void> => {
    if (released) return;
    released = true;
    held.leases--;
    if (held.leases > 0) return;
    const { key: heldKey } = held;
    if (heldKey === null) return close(held, opened);
    if (registry.get(heldKey) === held) registry.delete(heldKey);
    const done = close(held, opened);
    closing.set(heldKey, done);
    try {
      await done;
    } finally {
      if (closing.get(heldKey) === done) closing.delete(heldKey);
    }
  };
  if (signal.aborted) {
    await release();
    throw cancelled();
  }
  return { instance: opened.instance, readOnlyInstance: held.readOnly, temp: opened.temp, release };
}
