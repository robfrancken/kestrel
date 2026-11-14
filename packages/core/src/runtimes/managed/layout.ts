import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { MANAGED_RUNTIME_KINDS, ManagedVersionSchema, type ManagedRuntimeKind } from '@suite/contracts';
import { z } from 'zod';

import { isInsidePath } from './manifest';

// Where managed runtimes live (sites Phase 3 plan §3.1.3): <dataDir>/runtimes/<kind>/<version>/, shared with `code`.
// A runtime counts as installed once its `.installed` marker is written, which the installer does last, just before
// the folder is renamed into place. Half-finished work lives in `.partial/` and is removed at the next start. A kind
// or version folder counts only as a real folder: a link to one elsewhere is never listed, walked or run (review of
// #331).

export interface InstalledRuntime {
  kind: ManagedRuntimeKind;
  version: string;
  path: string;
  bin: string; // absolute
}

export interface RuntimeMarker {
  sha256: string;
  size: number;
  bin: string; // relative to the runtime folder
  installedAt: string;
}

export const MARKER = '.installed';
const MARKER_MAX_BYTES = 4096;

const MarkerSchema = z.object({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().nonnegative(),
  bin: z.string().max(256).refine(isInsidePath),
  installedAt: z.string().max(64),
});

export const runtimesRoot = (dataDir: string): string => path.join(dataDir, 'runtimes');
export const partialRoot = (dataDir: string): string => path.join(runtimesRoot(dataDir), '.partial');

/** The folder of one runtime; throws for anything that isn't a kind and a version. */
export function runtimeDir(dataDir: string, kind: ManagedRuntimeKind, version: string): string {
  if (
    !(MANAGED_RUNTIME_KINDS as readonly string[]).includes(kind) ||
    !ManagedVersionSchema.safeParse(version).success
  )
    throw new Error(`Not a managed runtime: ${kind} ${version}`);
  return path.join(runtimesRoot(dataDir), kind, version);
}

export async function writeMarker(dir: string, marker: RuntimeMarker): Promise<void> {
  await writeFile(path.join(dir, MARKER), JSON.stringify(marker), { mode: 0o600, flag: 'wx' });
}

/** A marker's text as written by writeMarker, or null for anything else (too long, not JSON, a path outside). */
export function parseMarker(text: string): RuntimeMarker | null {
  if (text.length > MARKER_MAX_BYTES) return null;
  try {
    const parsed = MarkerSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function readMarker(dir: string): Promise<RuntimeMarker | null> {
  const text = await readFile(path.join(dir, MARKER), 'utf8').catch(() => null);
  return text === null ? null : parseMarker(text);
}

/** The version folders of each kind, whether installed or not. */
/** Whether `dir` is a folder itself, by lstat: a link to a folder is not. */
const isRealFolder = (dir: string): Promise<boolean> =>
  lstat(dir).then(
    (info) => info.isDirectory(),
    () => false,
  );

/** The version folders of each kind, whether installed or not; real folders only, never a link. */
async function versionFolders(
  dataDir: string,
): Promise<{ kind: ManagedRuntimeKind; version: string; dir: string }[]> {
  const found: { kind: ManagedRuntimeKind; version: string; dir: string }[] = [];
  for (const kind of MANAGED_RUNTIME_KINDS) {
    const kindDir = path.join(runtimesRoot(dataDir), kind);
    if (!(await isRealFolder(kindDir))) continue;
    const entries = await readdir(kindDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1)))
      if (entry.isDirectory() && ManagedVersionSchema.safeParse(entry.name).success)
        found.push({ kind, version: entry.name, dir: runtimeDir(dataDir, kind, entry.name) });
  }
  return found;
}

/** Every installed runtime, by kind then version. */
export async function installedRuntimes(dataDir: string): Promise<InstalledRuntime[]> {
  const installed: InstalledRuntime[] = [];
  for (const { kind, version, dir } of await versionFolders(dataDir)) {
    const marker = await readMarker(dir);
    if (marker) installed.push({ kind, version, path: dir, bin: path.join(dir, marker.bin) });
  }
  return installed;
}

/** At core start: removes `.partial/` and any version folder without a marker. */
export async function cleanPartial(dataDir: string): Promise<void> {
  await rm(partialRoot(dataDir), { recursive: true, force: true });
  for (const { dir } of await versionFolders(dataDir))
    if ((await readMarker(dir)) === null) await rm(dir, { recursive: true, force: true });
}

/** The bytes of the files under `dir`, by lstat: a link is counted as itself and never followed, `dir` included. */
export async function folderBytes(dir: string): Promise<number> {
  if (!(await isRealFolder(dir))) return 0;
  let total = 0;
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const file = path.join(dir, name);
    const info = await lstat(file).catch(() => null);
    if (info?.isDirectory()) total += await folderBytes(file);
    else if (info !== null) total += info.size;
  }
  return total;
}

export async function removeRuntime(
  dataDir: string,
  kind: ManagedRuntimeKind,
  version: string,
): Promise<void> {
  // One rename takes the runtime out of its place, so a file that can't be deleted (locked on Windows) never leaves
  // half a runtime there; what is left waits in .partial/ for the next start's cleanPartial.
  const partial = partialRoot(dataDir);
  await mkdir(partial, { recursive: true, mode: 0o700 });
  const removed = path.join(partial, `remove-${randomBytes(6).toString('hex')}`);
  try {
    await rename(runtimeDir(dataDir, kind, version), removed);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  await rm(removed, { recursive: true, force: true });
}
