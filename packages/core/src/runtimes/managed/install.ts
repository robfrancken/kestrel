import { randomBytes } from 'node:crypto';
import { mkdir, rm, stat, statfs } from 'node:fs/promises';
import path from 'node:path';

import type { EgressGate } from '@suite/egress';

import { resolveInside } from '#core/util/inside-root';
import { downloadVerified, extractArchive, renameRetrying, type ExtractDeps } from '#core/util/install';

import { InstallError } from './errors';
import { installedRuntimes, partialRoot, runtimeDir, writeMarker, type InstalledRuntime } from './layout';
import type { ManifestEntry } from './manifest';
import { checkSigner, probeRuntime, runProbe, type ProbeRunner } from './probe';

export { InstallError } from './errors';

// Installing one manifest entry (sites Phase 3 plan §3.1.3): download and verify, unpack into a folder of its own under
// `.partial/`, check the Windows signer, probe, write the marker, and rename the folder into place. Any failure or a
// cancel leaves nothing behind: no download, no half-unpacked folder, no runtime. Two installs of one runtime at once
// each work in their own files; the one that lands second gives the first's. Progress throttling is the caller's
// (WP 13.15b's service); this installs, and says why it didn't, in fixed words (an fs error's message holds paths).
// macOS: nothing here strips the quarantine attribute from what it unpacks.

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

/** Room for the download and the most it may unpack to; a tar.xz is first written out as a plain tar as well. */
const roomFor = (entry: ManifestEntry): number =>
  entry.size + entry.unpackedMax * (entry.archive === 'tar.xz' ? 2 : 1);

/** Any failure that isn't already an InstallError or a cancel, in fixed words. */
function installFailure(entry: ManifestEntry, error: unknown): InstallError {
  // Every InstallError a runtime install throws carries a runtime install problem.
  if (error instanceof InstallError) return error;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOSPC' || code === 'EDQUOT'
    ? new InstallError('diskFull', `There isn’t room to install ${entry.kind} ${entry.version}`)
    : new InstallError('probeFailed', `${entry.kind} ${entry.version} couldn’t be installed`);
}

/** This entry's runtime, if it is installed. */
async function installedAlready(
  dataDir: string,
  entry: ManifestEntry,
): Promise<InstalledRuntime | undefined> {
  return (await installedRuntimes(dataDir)).find(
    (runtime) => runtime.kind === entry.kind && runtime.version === entry.version,
  );
}

async function statfsFree(dir: string): Promise<number> {
  const info = await statfs(dir);
  return info.bavail * info.bsize;
}

export async function installManaged(entry: ManifestEntry, deps: InstallDeps): Promise<InstalledRuntime> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(deps.installId)) throw new Error(`Not an install id: ${deps.installId}`);
  const final = runtimeDir(deps.dataDir, entry.kind, entry.version);
  const already = await installedAlready(deps.dataDir, entry);
  if (already) return already;
  const partial = partialRoot(deps.dataDir);
  try {
    await mkdir(partial, { recursive: true, mode: 0o700 });
    if ((await (deps.freeBytes ?? statfsFree)(partial)) < roomFor(entry))
      throw new InstallError('diskFull', `There isn’t room to install ${entry.kind} ${entry.version}`);
  } catch (error) {
    throw installFailure(entry, error);
  }
  // This install's own files, whatever id the caller gave: two installs never touch each other's.
  const own = `${deps.installId}-${randomBytes(6).toString('hex')}`;
  const download = path.join(partial, `${own}.download`);
  const unpacked = path.join(partial, own);
  const run = deps.run ?? runProbe;
  const progress = (step: InstallProgress['step'], received: number) =>
    deps.onProgress({ step, received, total: entry.size });
  try {
    progress('download', 0);
    const label = `${entry.kind} ${entry.version}`;
    await downloadVerified({ ...entry, label }, download, {
      purpose: { applet: 'sites', reason: 'download', source: { kind: 'download', jobId: deps.installId } },
      gate: deps.gate,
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
      { archive: entry.archive, strip: entry.strip, unpackedMax: entry.unpackedMax, bin: entry.bin },
      deps.unxz === undefined ? {} : { unxz: deps.unxz },
      deps.signal,
    );
    await rm(download, { force: true });
    deps.signal.throwIfAborted();
    // The file itself, through any link, and only inside what was unpacked: the signer check and the probe run it.
    const resolved = await resolveInside(unpacked, path.join(unpacked, entry.bin)).catch(() => null);
    if (resolved === null || resolved.state === 'outside')
      throw new InstallError('unsafeArchive', `The download’s ${entry.bin} isn’t inside its folder`);
    if (resolved.state === 'missing' || !(await stat(resolved.real)).isFile())
      throw new InstallError('probeFailed', `The download has no ${entry.bin}`);
    const bin = resolved.real;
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
    try {
      await renameRetrying(unpacked, final, {
        platform: deps.platform,
        landed: async () => (await installedAlready(deps.dataDir, entry)) !== undefined,
      });
    } catch (error) {
      // Another install of this runtime landed first: give it (this one's files go below).
      const landed = await installedAlready(deps.dataDir, entry);
      if (landed === undefined) throw error;
      await rm(unpacked, { recursive: true, force: true });
      return landed;
    }
    return { kind: entry.kind, version: entry.version, path: final, bin: path.join(final, entry.bin) };
  } catch (error) {
    await rm(unpacked, { recursive: true, force: true });
    await rm(download, { force: true });
    deps.signal.throwIfAborted();
    throw installFailure(entry, error);
  }
}
