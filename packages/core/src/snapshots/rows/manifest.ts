import { chmod, lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { SNAPSHOT_ID_PATTERN, SNAPSHOT_TABLES_MAX, suiteError } from '@suite/contracts';
import { z } from 'zod';

import { snapshotsDir } from '../engines';

// A rows snapshot's folder (capture and snapshot design §10.3, WP 13.19b): `<dataDir>/snapshots/<id>/`, 0700, with a
// file per keyed table it read, `<n>.ndjson` (the column names on the first line, then each row's values in key
// order, one JSON array a line), and `index.json`, written last, which lists every table: its key and the key's types
// (null: keyless or a session table, its count only), its file, its rows, and whether it was read (the 256 MB cap or the 200-table cap stops a snapshot;
// tables past SNAPSHOT_TABLES_MAX are only counted, in `more`). Every file is 0600. The diff reads only these.

export const MANIFEST = 'index.json';
export const tableFile = (n: number): string => `${n}.ndjson`;

const ManifestSchema = z.strictObject({
  // 2: each key column's type (the review of #374).
  version: z.literal(2),
  tables: z
    .array(
      z
        .strictObject({
          schema: z.string().nullable(),
          name: z.string(),
          key: z.array(z.string()).min(1).nullable(),
          keyTypes: z.array(z.string()).nullable(),
          file: z.number().int().nonnegative().nullable(),
          rows: z.number().int().nonnegative(),
          read: z.boolean(),
        })
        .refine(
          (table) => (table.key?.length ?? 0) === (table.keyTypes?.length ?? 0),
          'A type for each key column',
        ),
    )
    .max(SNAPSHOT_TABLES_MAX),
  more: z.number().int().nonnegative(),
});

export type RowsManifest = z.infer<typeof ManifestSchema>;
export type RowsManifestTable = RowsManifest['tables'][number];

const gone = () => suiteError('NOT_FOUND', 'That rows snapshot is gone or can’t be read');

/** A rows snapshot's manifest, from a real folder (never a link), or NOT_FOUND. */
export async function readManifest(dir: string): Promise<RowsManifest> {
  const found = await lstat(dir).catch(() => null);
  if (!found?.isDirectory()) throw gone();
  const text = await readFile(path.join(dir, MANIFEST), 'utf8').catch(() => null);
  if (text === null) throw gone();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw gone();
  }
  const parsed = ManifestSchema.safeParse(json);
  if (!parsed.success) throw gone();
  return parsed.data;
}

/** Writes the manifest last, through a temporary name, so a folder with one is a finished snapshot. */
export async function writeManifest(dir: string, manifest: RowsManifest): Promise<number> {
  const text = JSON.stringify(manifest);
  const part = path.join(dir, `.${MANIFEST}.part`);
  await writeFile(part, text, { mode: 0o600, flag: 'wx' });
  await rename(part, path.join(dir, MANIFEST));
  return Buffer.byteLength(text);
}

/** A table file as the snapshot leaves it: 0600. */
export const sealFile = (file: string): Promise<void> => chmod(file, 0o600);

/**
 * Removes a rows snapshot's folder: only `<dataDir>/snapshots/<id>` for a snapshot id, and only a real folder (a link
 * there is removed, never followed).
 */
export async function removeRowsFolder(dataDir: string, id: string): Promise<void> {
  if (!SNAPSHOT_ID_PATTERN.test(id)) return;
  const dir = path.join(snapshotsDir(dataDir), id);
  const found = await lstat(dir).catch(() => null);
  if (found === null) return;
  await rm(dir, { recursive: found.isDirectory(), force: true });
}
