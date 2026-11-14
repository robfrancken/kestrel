import { randomUUID } from 'node:crypto';
import { chmod, mkdir } from 'node:fs/promises';
import path from 'node:path';

import { SNAPSHOT_TABLES_MAX, type CellValue, type ConnectionConfig } from '@suite/contracts';

import { jobSessionKey } from '#core/jobs';
import { checkAppReads, collect, summaries } from '#core/runtime/table/statements';
import type { CoreServices, JobHandle, OriginPort } from '#core/services';
import type { SiteRecord, SnapshotRow } from '#core/store/types';
import { ensureOpen, jobSession, throwIfCancelled } from '#core/transfer/common';
import { resolveSource } from '#core/transfer/export/sources';
import { createTempFileWriter } from '#core/transfer/io';
import { ownSnapshotsDir } from '../engines';
import { requireRoom } from '../service';
import { refusal, requireLocal } from '../targets';
import { catalogSql, columnsSql, countSql, rowsEngine, selectSql, tablesOf, type RowsTable } from './catalog';
import { removeRowsFolder, sealFile, tableFile, writeManifest, type RowsManifestTable } from './manifest';
import { isSecretColumn, isSessionTable, mayBeSessionTable } from './secret';
import { countOf, digestOf, storedValue } from './values';

// A rows snapshot (capture and snapshot design §10.3, §14, WP 13.19b): every table of a branch site's own local
// database, each keyed one's rows in key order through the export engine's streaming read (never the result store),
// each keyless one's count, and a framework's session table's count alone (no value of it is kept), into its folder
// (manifest.ts), written about 1 MiB at a time with the event loop let in between. Every statement is a read the
// safety gate checks as the app's (checkAppReads; the export's query source checks its own again). At most 200 keyed
// tables and 256 MB: past either, the snapshot stops there and the manifest says which tables it didn't read. Only a
// database a branch site's record says `sites` created is read, on a local target: never a Server's, a shared or a
// remote one. A secret column in a table's key stays as it is on disk (the merge's order needs it), in the 0700
// folder, which goes when the diff is made and a day after the snapshot at most.

export const ROWS_MAX_BYTES = 256 * 1024 ** 2;
export const ROWS_TABLES_MAX = 200;

/** About how much a sink writes before it yields to the event loop (the review of #374). */
export const YIELD_BYTES = 1024 * 1024;

/** Thrown from a table's rows when the snapshot passes its cap. */
export class CapReached extends Error {}

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/**
 * Writes each value as one JSON line, about YIELD_BYTES at a time, yielding to the event loop between writes, so a
 * wide table never blocks the core; CapReached once `budget.bytes` passes `budget.room`.
 */
export async function writeLines(
  write: (text: string) => Promise<void>,
  values: readonly unknown[],
  budget: { bytes: number; room: number },
  pause: () => Promise<void> = tick,
): Promise<void> {
  let text = '';
  let pending = 0;
  for (const value of values) {
    const line = `${JSON.stringify(value)}\n`;
    const size = Buffer.byteLength(line);
    budget.bytes += size;
    if (budget.bytes > budget.room) throw new CapReached();
    text += line;
    pending += size;
    if (pending >= YIELD_BYTES) {
      await write(text);
      await pause();
      text = '';
      pending = 0;
    }
  }
  if (text !== '') await write(text);
}

/** The branch site whose record says `sites` created this database, or `targetNotLocal`. */
export function requireBranchDatabase(
  services: Pick<CoreServices, 'store'>,
  config: ConnectionConfig,
  database: string,
): SiteRecord {
  const site = services.store.sites.list().find((record) => {
    const db = record.branch?.database;
    if (!db || db.createdBy !== 'sites') return false;
    if (config.engine === 'sqlite')
      return db.file !== null && config.file !== null && path.resolve(db.file) === path.resolve(config.file);
    return db.connectionId === config.id && db.name === database;
  });
  if (site === undefined)
    throw refusal(
      'targetNotLocal',
      `${database} isn’t a branch site’s own database`,
      'Step diffs read only the database a branch site made.',
    );
  return site;
}

/**
 * Streams one keyed table into `file`; null when the snapshot's `room` ran out, the file then removed. A secret column
 * that isn't part of the key is kept as its value's digest only: the diff shows it as [redacted] anyway, and still sees
 * that it changed. A key column is kept as it is, which the merge's order needs.
 */
async function writeTable(
  services: CoreServices,
  source: { connectionId: string; database: string | null; sql: string; key: readonly string[] },
  file: string,
  job: JobHandle,
  room: number,
): Promise<{ rows: number; bytes: number } | null> {
  const { key, ...query } = source;
  const [unit] = await resolveSource(services, { kind: 'query', ...query });
  const writer = await createTempFileWriter(file);
  let rows = 0;
  const budget = { bytes: 0, room };
  let secret: boolean[] = [];
  const lines = (values: unknown[]) => writeLines((text) => writer.write(text), values, budget);
  try {
    await unit!.feed(job, {
      columns: (names) => {
        secret = names.map((name) => isSecretColumn(name) && !key.includes(name));
        return lines([names]);
      },
      rows: async (batch) => {
        await lines(
          batch.map((row: CellValue[]) =>
            row.map((value, i) => (secret[i] ? digestOf(value) : storedValue(value))),
          ),
        );
        rows += batch.length;
      },
    });
    await writer.commit();
    await sealFile(file);
    return { rows, bytes: budget.bytes };
  } catch (error) {
    await writer.abort();
    if (error instanceof CapReached) return null;
    throw error;
  }
}

/** A rows snapshot's progress (WP 14.14a): after each table, how many it went through of how many, and rows read. */
export interface RowsProgress {
  tables: number;
  of: number;
  rows: number;
}

export interface RowsOptions {
  maxBytes?: number;
  /** The job it runs as (WP 14.14a), whose session it reads on; else one of its own. */
  job?: JobHandle;
  onProgress?: (progress: RowsProgress) => void;
}

export async function takeRows(
  services: CoreServices,
  target: { connectionId: string; database: string },
  requester: OriginPort,
  signal: AbortSignal,
  options: RowsOptions = {},
): Promise<{ snapshotId: string }> {
  const { config } = requireLocal(services, target.connectionId);
  const engine = rowsEngine(config.engine);
  const site = requireBranchDatabase(services, config, target.database);
  const maxBytes = options.maxBytes ?? ROWS_MAX_BYTES;
  requireRoom(services.store, maxBytes);
  await ensureOpen(services, config.id, requester);

  const id = randomUUID();
  const dir = path.join(await ownSnapshotsDir(services.paths.dataDir), id);
  const record: SnapshotRow = {
    id,
    kind: 'rows',
    engine: config.engine,
    connectionId: config.id,
    database: target.database,
    method: 'file',
    file: dir,
    serverName: null,
    label: null,
    origin: 'step',
    siteId: site.id,
    bytes: null,
    createdAt: new Date().toISOString(),
  };
  // The record first: the sweep leaves a folder its record names alone until the day is out.
  services.store.snapshots.put(record);
  const job: JobHandle = options.job ?? { jobId: `snapshot-rows-${id}`, signal, progress: () => undefined };
  const sessionKey = jobSessionKey(job.jobId);
  const database = engine === 'sqlite' ? null : target.database;
  try {
    await mkdir(dir, { mode: 0o700 });
    await chmod(dir, 0o700);
    const session = await jobSession(services, config.id, job, database);
    const dialect = session.dialect();
    const run = async (sql: string) => {
      throwIfCancelled(signal);
      await checkAppReads(services.safety, config.id, sessionKey, summaries([sql], dialect.sqlToolsDialect));
      const { collected, options } = collect(signal);
      await session.execute(sql, { origin: 'app', ...options });
      return collected;
    };
    const read = async (sql: string): Promise<CellValue[][]> => (await run(sql)).rows;
    /** A framework's session table (the review of #374), told by its columns: every row a secret, counted only. */
    const isSessions = async (table: RowsTable): Promise<boolean> => {
      if (!mayBeSessionTable(table.name)) return false;
      const { columns } = await run(columnsSql(engine, dialect, target.database, table));
      return isSessionTable(
        table.name,
        (columns ?? []).map((column) => column.name),
      );
    };

    const tables = tablesOf(engine, await read(catalogSql(engine, dialect, target.database)));
    const entries: RowsManifestTable[] = [];
    const taken = { keyed: 0, keyless: 0, bytes: 0, stopped: false };
    /** One table into the snapshot; the rows it read. */
    const take = async (n: number, table: RowsTable): Promise<number> => {
      const entry: RowsManifestTable = {
        schema: table.schema,
        name: table.name,
        key: table.key?.map((part) => part.column) ?? null,
        keyTypes: table.key?.map((part) => part.type) ?? null,
        file: null,
        rows: 0,
        read: false,
      };
      entries.push(entry);
      const capped =
        table.key === null ? taken.keyless++ >= ROWS_TABLES_MAX : taken.keyed++ >= ROWS_TABLES_MAX;
      if (taken.stopped || capped) return 0;
      throwIfCancelled(signal);
      if (table.key === null || (await isSessions(table))) {
        const [[count] = []] = await read(countSql(engine, dialect, target.database, table));
        Object.assign(entry, { key: null, keyTypes: null, rows: countOf(count), read: true });
        return entry.rows;
      }
      const written = await writeTable(
        services,
        {
          connectionId: config.id,
          database,
          sql: selectSql(engine, dialect, target.database, table),
          key: entry.key ?? [],
        },
        path.join(dir, tableFile(n)),
        job,
        maxBytes - taken.bytes,
      );
      if (written === null) {
        taken.stopped = true;
        return 0;
      }
      taken.bytes += written.bytes;
      Object.assign(entry, { file: n, rows: written.rows, read: true });
      return written.rows;
    };
    const listed = tables.slice(0, SNAPSHOT_TABLES_MAX);
    let rows = 0;
    for (const [n, table] of listed.entries()) {
      rows += await take(n, table);
      options.onProgress?.({ tables: n + 1, of: listed.length, rows });
    }
    const more = Math.max(0, tables.length - SNAPSHOT_TABLES_MAX);
    taken.bytes += await writeManifest(dir, { version: 2, tables: entries, more });
    services.store.snapshots.put({ ...record, bytes: taken.bytes });
    return { snapshotId: id };
  } catch (error) {
    await removeRowsFolder(services.paths.dataDir, id).catch(() => undefined);
    services.store.snapshots.remove(id);
    throw error;
  } finally {
    await services.connections.closeSession(config.id, sessionKey).catch(() => undefined);
  }
}
