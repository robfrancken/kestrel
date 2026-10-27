import { randomUUID } from 'node:crypto';
import { chmod, mkdir } from 'node:fs/promises';
import path from 'node:path';

import { SNAPSHOT_TABLES_MAX, type CellValue, type ConnectionConfig } from '@suite/contracts';

import { jobSessionKey } from '#core/jobs';
import { checkAppReads, summaries } from '#core/runtime/table/statements';
import type { CoreServices, JobHandle, OriginPort } from '#core/services';
import type { SiteRecord, SnapshotRow } from '#core/store/types';
import { ensureOpen, jobSession, throwIfCancelled } from '#core/transfer/common';
import { resolveSource } from '#core/transfer/export/sources';
import { createTempFileWriter } from '#core/transfer/io';
import { ownSnapshotsDir } from '../engines';
import { requireRoom } from '../service';
import { refusal, requireLocal } from '../targets';
import { catalogSql, countSql, rowsEngine, selectSql, tablesOf } from './catalog';
import { removeRowsFolder, sealFile, tableFile, writeManifest, type RowsManifestTable } from './manifest';
import { storedValue } from './values';

// A rows snapshot (capture and snapshot design §10.3, §14, WP 13.19b): every table of a branch site's own local
// database, each keyed one's rows in key order through the export engine's streaming read (never the result store),
// each keyless one's count, into its folder (manifest.ts). Every statement is a read the safety gate checks as the
// app's (checkAppReads; the export's query source checks its own again). At most 200 keyed tables and 256 MB: past
// either, the snapshot stops there and the manifest says which tables it didn't read. Only a database a branch
// site's record says `sites` created is read, on a local target: never a Server's, a shared or a remote one.

export const ROWS_MAX_BYTES = 256 * 1024 ** 2;
export const ROWS_TABLES_MAX = 200;

/** Thrown from a table's rows when the snapshot passes its cap. */
class CapReached extends Error {}

/** The branch site whose record says `sites` created this database, or `targetNotLocal`. */
function requireBranchDatabase(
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

/** A count as the driver gives it: a number, its text, or a big integer. */
const countOf = (cell: unknown): number =>
  Number(typeof cell === 'object' && cell !== null && 'v' in cell ? (cell as { v: string }).v : cell);

/** Streams one keyed table into `file`; null when the snapshot's `room` ran out, the file then removed. */
async function writeTable(
  services: CoreServices,
  source: { connectionId: string; database: string | null; sql: string },
  file: string,
  job: JobHandle,
  room: number,
): Promise<{ rows: number; bytes: number } | null> {
  const [unit] = await resolveSource(services, { kind: 'query', ...source });
  const writer = await createTempFileWriter(file);
  let rows = 0;
  let bytes = 0;
  const lines = async (values: unknown[]): Promise<void> => {
    let text = '';
    for (const value of values) {
      const line = `${JSON.stringify(value)}\n`;
      bytes += Buffer.byteLength(line);
      if (bytes > room) throw new CapReached();
      text += line;
    }
    await writer.write(text);
  };
  try {
    await unit!.feed(job, {
      columns: (names) => lines([names]),
      rows: async (batch) => {
        await lines(batch.map((row: CellValue[]) => row.map(storedValue)));
        rows += batch.length;
      },
    });
    await writer.commit();
    await sealFile(file);
    return { rows, bytes };
  } catch (error) {
    await writer.abort();
    if (error instanceof CapReached) return null;
    throw error;
  }
}

export async function takeRows(
  services: CoreServices,
  target: { connectionId: string; database: string },
  requester: OriginPort,
  signal: AbortSignal,
  options: { maxBytes?: number } = {},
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
  const job: JobHandle = { jobId: `snapshot-rows-${id}`, signal, progress: () => undefined };
  const sessionKey = jobSessionKey(job.jobId);
  const database = engine === 'sqlite' ? null : target.database;
  try {
    await mkdir(dir, { mode: 0o700 });
    await chmod(dir, 0o700);
    const session = await jobSession(services, config.id, job, database);
    const dialect = session.dialect();
    const read = async (sql: string): Promise<unknown[][]> => {
      throwIfCancelled(signal);
      await checkAppReads(services.safety, config.id, sessionKey, summaries([sql], dialect.sqlToolsDialect));
      const rows: unknown[][] = [];
      await session.execute(sql, {
        origin: 'app',
        signal,
        batchSize: 1000,
        onColumns: () => undefined,
        onRows: (batch) => {
          rows.push(...batch);
          return Promise.resolve();
        },
      });
      return rows;
    };

    const tables = tablesOf(engine, await read(catalogSql(engine, dialect, target.database)));
    const entries: RowsManifestTable[] = [];
    const taken = { keyed: 0, keyless: 0, bytes: 0, stopped: false };
    for (const [n, table] of tables.slice(0, SNAPSHOT_TABLES_MAX).entries()) {
      const entry: RowsManifestTable = {
        schema: table.schema,
        name: table.name,
        key: table.key?.map((part) => part.column) ?? null,
        file: null,
        rows: 0,
        read: false,
      };
      entries.push(entry);
      const capped =
        table.key === null ? taken.keyless++ >= ROWS_TABLES_MAX : taken.keyed++ >= ROWS_TABLES_MAX;
      if (taken.stopped || capped) continue;
      throwIfCancelled(signal);
      if (table.key === null) {
        const [[count] = []] = await read(countSql(engine, dialect, target.database, table));
        Object.assign(entry, { rows: countOf(count), read: true });
        continue;
      }
      const written = await writeTable(
        services,
        {
          connectionId: config.id,
          database,
          sql: selectSql(engine, dialect, target.database, table),
        },
        path.join(dir, tableFile(n)),
        job,
        maxBytes - taken.bytes,
      );
      if (written === null) {
        taken.stopped = true;
        continue;
      }
      taken.bytes += written.bytes;
      Object.assign(entry, { file: n, rows: written.rows, read: true });
    }
    const more = Math.max(0, tables.length - SNAPSHOT_TABLES_MAX);
    taken.bytes += await writeManifest(dir, { version: 1, tables: entries, more });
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
