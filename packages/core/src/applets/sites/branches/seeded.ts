import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { suiteError } from '@suite/contracts';

import { readTextNoFollow } from '#core/files/read';

// Capture and snapshot design §10.1 and Q15 (WP 13.19d): Reset to clean state restores a branch's seeded snapshot only
// while the branch's migrations are the ones it was seeded with. Their digest (database/migrations' file names and
// contents, read without following a link) is kept by the snapshot's id in <dataDir>/sites/seeded/<id>.json, 0600 in
// a 0700 folder. A digest that can't be read is null, and a reset then migrates and seeds again.

/** A migrations folder past this many files, or a file past this size, isn't digested. */
const MAX_MIGRATIONS = 4000;
const MAX_MIGRATION_BYTES = 1024 * 1024;
const SNAPSHOT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The digest of `<siteRoot>/database/migrations`: every regular file's name and content; null when unreadable. */
export async function migrationsDigest(siteRoot: string): Promise<string | null> {
  const folder = path.join(siteRoot, 'database', 'migrations');
  const info = await lstat(folder).catch(() => null);
  if (info === null) return createHash('sha256').digest('hex');
  if (!info.isDirectory()) return null;
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => null);
  if (entries === null || entries.length > MAX_MIGRATIONS) return null;
  const hash = createHash('sha256');
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    // A link or anything else that isn't a plain file makes the folder one this digest doesn't vouch for.
    if (!entry.isFile()) return null;
    const text = await readTextNoFollow(path.join(folder, entry.name), MAX_MIGRATION_BYTES);
    if (text === null) return null;
    hash.update(`${entry.name}\0${createHash('sha256').update(text).digest('hex')}\0`);
  }
  return hash.digest('hex');
}

export interface SeededStore {
  /** The migrations digest a seeded snapshot was taken with, or null. */
  read(snapshotId: string): Promise<string | null>;
  /** Keeps `digest` for `snapshotId`, and forgets the digests of snapshots not in `keep`. */
  write(snapshotId: string, digest: string, keep: ReadonlySet<string>): Promise<void>;
  remove(snapshotId: string): Promise<void>;
}

export function seededStore(dataDir: string): SeededStore {
  const folder = path.join(dataDir, 'sites', 'seeded');
  const fileOf = (snapshotId: string) => path.join(folder, `${snapshotId}.json`);
  return {
    async read(snapshotId) {
      if (!SNAPSHOT_ID.test(snapshotId)) return null;
      const text = await readTextNoFollow(fileOf(snapshotId), 4096);
      if (text === null) return null;
      try {
        const { migrations } = JSON.parse(text) as { migrations?: unknown };
        return typeof migrations === 'string' && migrations.length <= 128 ? migrations : null;
      } catch {
        return null;
      }
    },

    async write(snapshotId, digest, keep) {
      if (!SNAPSHOT_ID.test(snapshotId)) throw suiteError('INVALID_INPUT', 'Not a snapshot’s id');
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await chmod(folder, 0o700);
      for (const name of await readdir(folder)) {
        const id = name.replace(/\.json$/, '');
        if (SNAPSHOT_ID.test(id) && id !== snapshotId && !keep.has(id)) await rm(fileOf(id), { force: true });
      }
      await writeFile(fileOf(snapshotId), JSON.stringify({ migrations: digest }), { mode: 0o600 });
    },

    async remove(snapshotId) {
      if (SNAPSHOT_ID.test(snapshotId)) await rm(fileOf(snapshotId), { force: true });
    },
  };
}
