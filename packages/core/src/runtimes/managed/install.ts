import { mkdir, rename, rm, stat, statfs } from 'node:fs/promises';
import path from 'node:path';

import type { EgressGate } from '@suite/egress';

import { downloadVerified } from './download';
import { InstallError } from './errors';
import { extractArchive, type ExtractDeps } from './extract';
import { installedRuntimes, partialRoot, runtimeDir, writeMarker, type InstalledRuntime } from './layout';
import type { ManifestEntry } from './manifest';
import { checkSigner, probeRuntime, runProbe, type ProbeRunner } from './probe';

export { InstallError } from './errors';

// Installing one manifest entry (sites Phase 3 plan §3.1.3): download and verify, unpack into `.partial/<installId>/`,
// check the Windows signer, probe, write the marker, and rename the folder into place. Any failure or a cancel leaves
// nothing behind: no download, no half-unpacked folder, no runtime. Concurrency and progress throttling are the
// caller's (WP 13.15b's service); this installs, and says why it didn't.

export interface InstallProgress {
  step: 'download' | 'verify' | 'extract' | 'probe';
  received: number;
  total: number;
}

export interface InstallDeps {
  gate: EgressGate;
  dataDir: string;
  /** The egress source's job id and the partial files' name: letters, digits, `-` and `_`. */
  installId: string;
  signal: AbortSignal;
  platform: NodeJS.Platform;
  onProgress(progress: InstallProgress): void;
  run?: ProbeRunner;
  /** Free bytes where `dir` lives (default: statfs). */
  freeBytes?: (dir: string) => Promise<number>;
  idleMs?: number;
  now?: () => Date;
  unxz?: ExtractDeps['unxz'];
}

/** An install needs room for the download and what it unpacks to. */
const ROOM_FACTOR = 3;

async function statfsFree(dir: string): Promise<number> {
  const info = await statfs(dir);
  return info.bavail * info.bsize;
}

export async function installManaged(entry: ManifestEntry, deps: InstallDeps): Promise<InstalledRuntime> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(deps.installId)) throw new Error(`Not an install id: ${deps.installId}`);
  const final = runtimeDir(deps.dataDir, entry.kind, entry.version);
  const already = (await installedRuntimes(deps.dataDir)).find(
    (runtime) => runtime.kind === entry.kind && runtime.version === entry.version,
  );
  if (already) return already;
  const partial = partialRoot(deps.dataDir);
  await mkdir(partial, { recursive: true, mode: 0o700 });
  if ((await (deps.freeBytes ?? statfsFree)(partial)) < entry.size * ROOM_FACTOR)
    throw new InstallError('diskFull', `There isn’t room to install ${entry.kind} ${entry.version}`);
  const download = path.join(partial, `${deps.installId}.download`);
  const unpacked = path.join(partial, deps.installId);
  const run = deps.run ?? runProbe;
  const progress = (step: InstallProgress['step'], received: number) =>
    deps.onProgress({ step, received, total: entry.size });
  try {
    progress('download', 0);
    await downloadVerified(entry, download, {
      gate: deps.gate,
      installId: deps.installId,
      signal: deps.signal,
      onProgress: (received) => progress('download', received),
      ...(deps.idleMs === undefined ? {} : { idleMs: deps.idleMs }),
      ...(deps.now === undefined ? {} : { now: deps.now }),
    });
    progress('verify', entry.size);
    progress('extract', entry.size);
    await extractArchive(
      download,
      unpacked,
      { archive: entry.archive, strip: entry.strip, unpackedMax: entry.unpackedMax },
      deps.unxz === undefined ? {} : { unxz: deps.unxz },
      deps.signal,
    );
    await rm(download, { force: true });
    deps.signal.throwIfAborted();
    const bin = path.join(unpacked, entry.bin);
    const found = await stat(bin).catch(() => null);
    if (!found?.isFile()) throw new InstallError('probeFailed', `The download has no ${entry.bin}`);
    if (deps.platform === 'win32' && entry.signer !== undefined) await checkSigner(bin, entry.signer, run);
    progress('probe', entry.size);
    await probeRuntime(entry, bin, run);
    deps.signal.throwIfAborted();
    await writeMarker(unpacked, {
      sha256: entry.sha256,
      size: entry.size,
      bin: entry.bin,
      installedAt: (deps.now?.() ?? new Date()).toISOString(),
    });
    await mkdir(path.dirname(final), { recursive: true, mode: 0o700 });
    await rename(unpacked, final);
    return { kind: entry.kind, version: entry.version, path: final, bin: path.join(final, entry.bin) };
  } catch (error) {
    await rm(unpacked, { recursive: true, force: true });
    await rm(download, { force: true });
    deps.signal.throwIfAborted();
    throw error;
  }
}
