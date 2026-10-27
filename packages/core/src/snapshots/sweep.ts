import { lstat, readdir, rm } from 'node:fs/promises';
import path from 'node:path';

import { SNAPSHOT_ID_PATTERN } from '@suite/contracts';

import type { CoreServices, InternalSessionKey } from '#core/services';
import type { SnapshotRow } from '#core/store/types';
import { dropOwnSql, removeFile, snapshotsDir, statement } from './engines';

// The sweep (capture and snapshot design §11, WP 13.19a), at core start and every hour: what a crash or a removed
// connection left. It deletes, under <dataDir>/snapshots/, `.part` files and snapshot files no record names; drops the
// records whose file is gone, and those of connections that no longer exist (with their files); and drops the template
// copy of a record a crash left without its size, an hour on. A template database is dropped only through the safety
// gate on origin `restore`, only by its own `__snap_<id>` name checked again just before, only on a local connection
// that is open now (the sweep never signs in), and never when the gate asks to confirm: then it waits for the next.

/** How long a template copy may take before its record without a size counts as a crash's. */
const PENDING_MS = 60 * 60 * 1000;
const OWN_FILE = /^([0-9a-f-]{36})\.(sqlite|dump|sql)$/;
const PART_FILE = /^\..+\.[0-9a-f]{12}\.part$/;

/** Drops a template snapshot's database when that can be done now without asking; whether it was. */
export async function dropOwnDatabase(services: CoreServices, row: SnapshotRow): Promise<boolean> {
  if (row.method !== 'template' || services.connections.info(row.connectionId) === null) return false;
  const sql = dropOwnSql(services, row);
  const key: InternalSessionKey = `job:snapshot-sweep:${row.id}`;
  const session = await services.connections.session(row.connectionId, key, { database: 'postgres' });
  try {
    const allowed = await services.safety.check({
      connectionId: row.connectionId,
      sessionKey: key,
      statements: [statement(sql, session.dialect().sqlToolsDialect)],
      origin: 'restore',
    });
    if ('status' in allowed) return false;
    await session.execute(dropOwnSql(services, row), {
      origin: 'restore',
      signal: AbortSignal.timeout(60_000),
      batchSize: 1,
      onColumns: () => undefined,
      onRows: () => Promise.resolve(),
    });
    return true;
  } finally {
    await services.connections.closeSession(row.connectionId, key).catch(() => undefined);
  }
}

/** Removes an automatic snapshot {brand} no longer keeps: its file or its server copy, then its record. */
export async function removeOwn(services: CoreServices, row: SnapshotRow): Promise<boolean> {
  if (row.method === 'template') {
    if (!(await dropOwnDatabase(services, row).catch(() => false))) return false;
  } else await removeFile(row.file);
  services.store.snapshots.remove(row.id);
  return true;
}

const connectionExists = (services: CoreServices, connectionId: string): boolean =>
  services.store.connections.get(connectionId) !== null;

export async function sweepSnapshots(services: CoreServices, now = Date.now()): Promise<void> {
  const { store } = services;
  const rows = store.snapshots.list();
  for (const row of rows) {
    if (!connectionExists(services, row.connectionId)) {
      // Its server can't be reached any more: the record and its file go; a template copy stays on that server.
      await removeFile(row.file);
      store.snapshots.remove(row.id);
      continue;
    }
    if (row.method === 'template') {
      if (
        row.bytes === null &&
        now - Date.parse(row.createdAt) > PENDING_MS &&
        (await dropOwnDatabase(services, row).catch(() => false))
      )
        store.snapshots.remove(row.id);
      continue;
    }
    const found = row.file === null ? null : await lstat(row.file).catch(() => null);
    if (found === null || !found.isFile()) store.snapshots.remove(row.id);
  }

  const dir = snapshotsDir(services.paths.dataDir);
  const named = new Set(
    store.snapshots.list().flatMap((row) => (row.file === null ? [] : [path.basename(row.file)])),
  );
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const file = path.join(dir, name);
    const info = await lstat(file).catch(() => null);
    if (info === null || !info.isFile()) continue;
    const own = OWN_FILE.exec(name);
    const orphan = own !== null && SNAPSHOT_ID_PATTERN.test(own[1]!) && !named.has(name);
    if (PART_FILE.test(name) || orphan) await rm(file, { force: true });
  }
}
