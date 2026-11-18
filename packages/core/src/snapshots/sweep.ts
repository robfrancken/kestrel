import { lstat, readdir, rm } from 'node:fs/promises';
import path from 'node:path';

import { SNAPSHOT_ID_PATTERN } from '@suite/contracts';

import type { CoreServices } from '#core/services';
import { removeFile, snapshotsDir } from './engines';
import { removeRowsFolder } from './rows/manifest';

// The sweep (capture and snapshot design §11, WP 13.19a), at core start and every hour: what a crash or a removed
// connection left under <dataDir>/snapshots/. It deletes `.part` files an hour old (a younger one may still be written)
// and snapshot files no record names, never those of a snapshot being made now; drops the records whose file is gone,
// and those of connections that no longer exist, with their files. It drops no database: a template copy a crash left
// is listed as a leftover for the user to remove through the normal remove plan, so the gate is never loosened for it
// (the coordinator's decision on the review of #364).
//
// Rows snapshots (WP 13.19b) live in `<id>/` folders: the sweep removes one with its record a day after it was taken
// (§11: they go as soon as their diff is made, and at most 24 hours after), or when its connection is gone, and a
// snapshot-named folder no record names once it is an hour old (a crash's; a younger one may be starting).

/** How long a snapshot may take before what it left counts as a crash's: a `.part` file, a template record. */
export const PENDING_MS = 60 * 60 * 1000;
/** How long a rows snapshot is kept at most. */
const ROWS_KEPT_MS = 24 * 60 * 60 * 1000;
const OWN_FILE = /^([0-9a-f-]{36})\.(sqlite|dump|sql)$/;
const PART_FILE = /^\..+\.[0-9a-f]{12}\.part$/;

export async function sweepSnapshots(
  services: CoreServices,
  inFlight: ReadonlySet<string> = new Set(),
  now = Date.now(),
): Promise<void> {
  const { store } = services;
  const { dataDir } = services.paths;
  for (const row of store.snapshots.list()) {
    if (inFlight.has(row.id)) continue;
    if (row.kind === 'rows') {
      const old = now - Date.parse(row.createdAt) > ROWS_KEPT_MS;
      if (old || store.connections.get(row.connectionId) === null) {
        await removeRowsFolder(dataDir, row.id);
        store.snapshots.remove(row.id);
      }
      continue;
    }
    if (store.connections.get(row.connectionId) === null) {
      // Its server can't be reached any more: the record and its file go; a template copy stays on that server.
      await removeFile(row.file);
      store.snapshots.remove(row.id);
      continue;
    }
    if (row.method === 'template') continue;
    const found = row.file === null ? null : await lstat(row.file).catch(() => null);
    if (found === null || !found.isFile()) store.snapshots.remove(row.id);
  }

  const dir = snapshotsDir(dataDir);
  const named = new Set(
    store.snapshots.list().flatMap((row) => (row.file === null ? [] : [path.basename(row.file)])),
  );
  const making = [...inFlight];
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    // A snapshot being made now owns its files, finished or not.
    if (making.some((id) => name.includes(id))) continue;
    const file = path.join(dir, name);
    const info = await lstat(file).catch(() => null);
    if (info?.isDirectory()) {
      // A rows snapshot's folder: its record keeps it; without one, a crash left it.
      const orphan = SNAPSHOT_ID_PATTERN.test(name) && store.snapshots.get(name) === null;
      if (orphan && now - info.mtimeMs > PENDING_MS) await removeRowsFolder(dataDir, name);
      continue;
    }
    // Otherwise only plain files: a link or anything else is left alone.
    if (info === null || !info.isFile()) continue;
    const own = OWN_FILE.exec(name);
    const orphan = own !== null && SNAPSHOT_ID_PATTERN.test(own[1]!) && !named.has(name);
    const stalePart = PART_FILE.test(name) && now - info.mtimeMs > PENDING_MS;
    if (stalePart || orphan) await rm(file, { force: true });
  }
}
