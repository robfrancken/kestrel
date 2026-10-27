import { lstat, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { MANAGED_RUNTIME_KINDS, ManagedVersionSchema, type ManagedRuntimeKind } from '@suite/contracts';
import { z } from 'zod';

import { isInsidePath } from './manifest';

// Where managed runtimes live (sites Phase 3 plan §3.1.3): <dataDir>/runtimes/<kind>/<version>/, shared with `code`.
// A runtime counts as installed once its `.installed` marker is written, which the installer does last, just before
// the folder is renamed into place. Half-finished work lives in `.partial/` and is removed at the next start.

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
async function versionFolders(
  dataDir: string,
): Promise<{ kind: ManagedRuntimeKind; version: string; dir: string }[]> {
  const found: { kind: ManagedRuntimeKind; version: string; dir: string }[] = [];
  for (const kind of MANAGED_RUNTIME_KINDS) {
    const names = await readdir(path.join(runtimesRoot(dataDir), kind)).catch(() => [] as string[]);
    for (const version of names.sort())
      if (ManagedVersionSchema.safeParse(version).success)
        found.push({ kind, version, dir: runtimeDir(dataDir, kind, version) });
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

/** The bytes of the files under `dir`, by lstat: a link is counted as itself and never followed. */
export async function folderBytes(dir: string): Promise<number> {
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
  await rm(runtimeDir(dataDir, kind, version), { recursive: true, force: true });
}
