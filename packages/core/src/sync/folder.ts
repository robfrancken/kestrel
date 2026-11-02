import { lstat, mkdir, opendir, realpath, rm, unlink } from 'node:fs/promises';
import path from 'node:path';

import { suiteError, SYNC_ENTITY_KINDS, type SyncEntityKind, type SyncReason } from '@suite/contracts';

import { readTextNoFollow } from '../files/read';
import { writeAtomically } from '../util/atomic-write';
import {
  encodeFile,
  entityPath,
  MANIFEST_FILE,
  parseEntityFile,
  parseEntityName,
  parseManifest,
  placeholderOf,
  SYNC_LAYOUT,
  SYNC_LIMITS,
  type SyncEnvelope,
  type SyncManifest,
} from './format';

// Reading and writing the sync folder (WP 5.20 plan §3.2.4; briefs/sync-plan.md changes 7 and 9). The folder is
// untrusted: the root must still be the folder configure recorded, kind folders must be real folders, every listing is
// capped, a name matches the layout before a path is built from it, files are read without following links and
// capped, and writes land atomically in a kind folder whose realpath is checked again just before the rename.
// Nothing here deletes anything locally: what can't be read is reported present and unread.

/** The sync folder: its path, and its realpath as configure recorded it. */
export interface SyncRoot {
  path: string;
  realPath: string;
}

export interface TargetSnapshot {
  manifest: SyncManifest;
  /** The envelopes that read and checked, by `<kind>/<id>`. */
  entries: Map<string, SyncEnvelope>;
  /** Every `<kind>/<id>` with a file here, read or not (oversized, half-written, placeholders): never a deletion. */
  present: Set<string>;
  /**
   * Kinds whose folder is missing (or isn't a folder). The engine counts such a kind as unreadable while its base
   * holds entities of it, never as their deletion: a cloud client may not have synced the folder yet (change 7).
   */
  missingKinds: Set<SyncEntityKind>;
  /** Files that matched the layout but were skipped: links, oversized, unparsable, invalid. */
  skipped: number;
}

const failure = (reason: SyncReason, message: string) =>
  suiteError('IO_ERROR', message, { data: { reason } });

const errno = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | null)?.code;

/** Throws targetMissing unless the root is still the folder configure recorded. */
async function checkRoot(root: SyncRoot): Promise<void> {
  const real = await realpath(root.path).catch(() => null);
  if (real !== root.realPath) throw failure('targetMissing', "The sync folder isn't where it was");
}

/** The names in a folder, scanning at most `max` entries (ignored names included), else tooLarge. */
async function listCapped(dir: string, max: number, signal?: AbortSignal): Promise<string[]> {
  const names: string[] = [];
  const handle = await opendir(dir);
  try {
    for await (const entry of handle) {
      if (names.length >= max) throw failure('tooLarge', 'The sync folder holds too many files');
      names.push(entry.name);
      signal?.throwIfAborted();
    }
  } finally {
    // The loop closes it unless it threw: closing twice throws ERR_DIR_CLOSED.
    await handle.close().catch(() => undefined);
  }
  return names;
}

/**
 * The state of a kind's folder: missing (or not a folder), or present. A link is refused for the whole run: it could
 * lead anywhere.
 */
async function kindFolder(root: SyncRoot, kind: SyncEntityKind): Promise<'missing' | 'present'> {
  const info = await lstat(path.join(root.path, SYNC_LAYOUT[kind])).catch((error: unknown) => {
    if (errno(error) === 'ENOENT') return null;
    throw error;
  });
  if (info === null) return 'missing';
  if (info.isSymbolicLink()) throw failure('symlink', `The sync folder's ${SYNC_LAYOUT[kind]} is a link`);
  return info.isDirectory() ? 'present' : 'missing';
}

const capOf = (kind: SyncEntityKind): number =>
  kind === 'savedQuery' ? SYNC_LIMITS.savedQueryBytes : SYNC_LIMITS.entityBytes;

async function readManifest(root: SyncRoot, versionPin: number | null): Promise<SyncManifest> {
  const file = path.join(root.path, MANIFEST_FILE);
  const info = await lstat(file).catch(() => null);
  // A missing manifest is a folder that isn't there (an unmounted drive), never "delete everything".
  if (info === null) throw failure('targetMissing', 'The sync folder has no manifest');
  if (info.isSymbolicLink()) throw failure('symlink', "The sync folder's manifest is a link");
  const text = await readTextNoFollow(file, SYNC_LIMITS.manifestBytes);
  if (text === null) throw failure('manifestInvalid', "The sync folder's manifest can't be read");
  const manifest = parseManifest(text, versionPin);
  if ('reason' in manifest)
    throw failure(
      manifest.reason,
      manifest.reason === 'formatTooNew'
        ? 'The sync folder was written by a newer version'
        : "The sync folder's manifest isn't valid",
    );
  return manifest;
}

/** Reads the whole folder, within SYNC_LIMITS. Throws IO_ERROR with `data.reason` before anything is applied. */
export async function readTarget(
  root: SyncRoot,
  options: { versionPin: number | null; signal?: AbortSignal },
): Promise<TargetSnapshot> {
  const { signal } = options;
  await checkRoot(root);
  await listCapped(root.path, SYNC_LIMITS.entriesInRoot, signal);
  const manifest = await readManifest(root, options.versionPin);
  const snapshot: TargetSnapshot = {
    manifest,
    entries: new Map(),
    present: new Set(),
    missingKinds: new Set(),
    skipped: 0,
  };
  let total = 0;
  for (const kind of SYNC_ENTITY_KINDS) {
    if ((await kindFolder(root, kind)) === 'missing') {
      snapshot.missingKinds.add(kind);
      continue;
    }
    const dir = SYNC_LAYOUT[kind];
    const names = await listCapped(path.join(root.path, dir), SYNC_LIMITS.entriesPerFolder, signal);
    const files: { id: string; name: string }[] = [];
    for (const name of names) {
      const placeholder = placeholderOf(name);
      const parsed = parseEntityName(dir, placeholder ?? name);
      if (parsed === null) continue;
      snapshot.present.add(`${kind}/${parsed.id}`);
      if (placeholder === null) files.push({ id: parsed.id, name });
    }
    if (files.length > SYNC_LIMITS.filesPerKind)
      throw failure('tooLarge', `The sync folder holds too many ${dir}`);
    for (const { id, name } of files) {
      signal?.throwIfAborted();
      const file = path.join(root.path, dir, name);
      const info = await lstat(file).catch(() => null);
      if (info === null || !info.isFile()) {
        snapshot.skipped++;
        continue;
      }
      const text = await readTextNoFollow(file, capOf(kind));
      if (text !== null) {
        total += Buffer.byteLength(text, 'utf8');
        if (total > SYNC_LIMITS.runBytes) throw failure('tooLarge', 'The sync folder holds too much data');
      }
      const envelope = text === null ? null : parseEntityFile(text, kind, id);
      if (envelope === null) snapshot.skipped++;
      else snapshot.entries.set(`${kind}/${id}`, envelope);
    }
  }
  return snapshot;
}

/** A kind's folder, made when missing (never through a link), and the check `beforeRename` runs. */
async function ensureKindFolder(root: SyncRoot, kind: SyncEntityKind): Promise<() => Promise<void>> {
  const dir = path.join(root.path, SYNC_LAYOUT[kind]);
  if ((await kindFolder(root, kind)) === 'missing')
    await mkdir(dir).catch((error: unknown) => {
      if (errno(error) !== 'EEXIST') throw error;
    });
  if ((await kindFolder(root, kind)) === 'missing')
    throw failure('symlink', `The sync folder's ${SYNC_LAYOUT[kind]} isn't a folder`);
  const expected = path.join(root.realPath, SYNC_LAYOUT[kind]);
  return async () => {
    if ((await realpath(dir).catch(() => null)) !== expected)
      throw failure('symlink', `The sync folder's ${SYNC_LAYOUT[kind]} changed while it was written`);
  };
}

function pathOf(kind: SyncEntityKind, id: string): string {
  const relative = entityPath(kind, id);
  if (relative === null) throw suiteError('INVALID_INPUT', `A ${kind} id the sync folder can't hold`);
  return relative;
}

/** Writes an entity's file atomically, mode 0600, with canonical bytes. */
export async function writeEntity(root: SyncRoot, envelope: SyncEnvelope): Promise<void> {
  const relative = pathOf(envelope.kind, envelope.id);
  await checkRoot(root);
  const beforeRename = await ensureKindFolder(root, envelope.kind);
  await writeAtomically(path.join(root.path, ...relative.split('/')), encodeFile(envelope), {
    what: 'The sync file',
    mode: 0o600,
    followLinks: false,
    beforeRename,
  });
}

/** Removes an entity's file by name: a link there is removed, never followed. Missing is fine. */
export async function removeEntity(root: SyncRoot, kind: SyncEntityKind, id: string): Promise<void> {
  const relative = pathOf(kind, id);
  await checkRoot(root);
  if ((await kindFolder(root, kind)) === 'missing') return;
  await unlink(path.join(root.path, ...relative.split('/'))).catch((error: unknown) => {
    if (errno(error) !== 'ENOENT') throw error;
  });
}

/** Writes the manifest atomically. */
export async function writeManifest(root: SyncRoot, manifest: SyncManifest): Promise<void> {
  await checkRoot(root);
  await writeAtomically(path.join(root.path, MANIFEST_FILE), encodeFile(manifest), {
    what: 'The sync manifest',
    mode: 0o600,
    followLinks: false,
    beforeRename: () => checkRoot(root),
  });
}

/** writeAtomically's temp names: `<name>.<12 hex>.tmp`. */
const OUR_TEMP = /^.+\.json\.[0-9a-f]{12}\.tmp$/;
const TEMP_AGE_MS = 3600_000;

/** Removes temp files of ours older than an hour, left by a run that stopped mid-write, in the root and kind folders. */
export async function cleanTemp(root: SyncRoot, now = Date.now()): Promise<void> {
  await checkRoot(root);
  const folders = [root.path];
  for (const kind of SYNC_ENTITY_KINDS)
    if ((await kindFolder(root, kind)) === 'present') folders.push(path.join(root.path, SYNC_LAYOUT[kind]));
  for (const dir of folders) {
    const names = await listCapped(
      dir,
      dir === root.path ? SYNC_LIMITS.entriesInRoot : SYNC_LIMITS.entriesPerFolder,
    );
    for (const name of names.filter((n) => OUR_TEMP.test(n))) {
      const file = path.join(dir, name);
      const info = await lstat(file).catch(() => null);
      if (info?.isFile() && now - info.mtimeMs > TEMP_AGE_MS) await rm(file, { force: true });
    }
  }
}
