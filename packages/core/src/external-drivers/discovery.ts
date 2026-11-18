import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import path from 'node:path';

import { withBrand } from '@suite/brand';
import type { DriverInfo } from '@suite/contracts';
import {
  DRIVER_PLATFORMS,
  DriverManifestSchema,
  EXTERNAL_DRIVER_PROTOCOL_VERSION,
  MANIFEST_FILE_NAME,
  protocolCompatible,
  type DriverManifest,
  type DriverPlatform,
} from '@suite/driver-api/protocol';

import { compareVersions } from '#core/runtimes/constraints';
import type { Logger } from '#core/services';
import { integrity, resolveLaunch, type LaunchSpec, type Unavailable } from './launch';

// Finding external drivers (WP 5.1 §3.1.1): `<driversDir>/<id>/<version>/suite-driver.json`. Discovery runs once at
// start, synchronously, and only reads folders and manifests: it never reads, hashes or runs a binary (the host checks
// the SHA-256 before every start). A driver it can't trust is skipped and logged; one it can trust but not start here
// is listed with why (`unavailable`), so the engine picker can say so. On POSIX every folder from the drivers folder
// down to the binary, and the binary, must be the user's and writable by nobody else (review of #482): otherwise
// another user could swap the binary between the SHA-256 check and the start. Messages for the user name paths inside
// the drivers folder; logs keep the full path.

/** The largest manifest read: anything bigger is skipped unread. */
const MAX_MANIFEST_BYTES = 1024 * 1024;

/** URL schemes no driver claims: a pasted web or file link is never a connection. */
const RESERVED_SCHEMES = new Set(['http', 'https', 'file']);

export interface DiscoveredDriver {
  manifest: DriverManifest;
  /** The SHA-256 of its manifest's bytes, as read: what an install record pins (WP 5.2). */
  manifestSha256: string;
  /** The version folder. */
  dir: string;
  /** How to start it; null when it's unavailable. */
  launch: LaunchSpec | null;
  unavailable: Unavailable | null;
}

export interface DiscoveryOptions {
  driversDir: string;
  /** This machine's platform (`currentPlatform()`); null when no manifest can ship for it. */
  platform: DriverPlatform | null;
  /** The built-in drivers, whose engines, URL schemes and file extensions an external driver can't claim. */
  builtins: readonly Pick<DriverInfo, 'engine' | 'urlSchemes' | 'fileExtensions'>[];
  logger: Logger;
  /** The uid that must own the driver's folders and binary; null (Windows) skips the check. */
  uid?: number | null;
  /**
   * WP 5.2 (plan §3.4): whether an installed version may run (plugins/trust-check.ts). Of the compatible versions the
   * highest trusted one is chosen; with none trusted, the highest is listed unavailable with the verdict. Without it
   * (5.1's conformance runner, pointed at a folder), every version is as 5.1 had it.
   */
  trust?: (candidate: {
    id: string;
    version: string;
    manifestSha256: string;
  }) => { ok: true } | { ok: false; reason: 'untrusted' | 'revoked'; message: string };
}

/** `${platform}-${arch}` when a manifest can ship a binary for it, else null. */
export function currentPlatform(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): DriverPlatform | null {
  const name = `${platform}-${arch}`;
  return (DRIVER_PLATFORMS as readonly string[]).includes(name) ? (name as DriverPlatform) : null;
}

/** The real folders in `dir` (not symlinks), sorted; none when it can't be read. */
function folders(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/**
 * The folder's manifest, or why it was skipped. Opened without following a symlink or blocking on a FIFO, checked to be
 * a regular file within the cap, and read at most one byte past it.
 */
function readManifest(
  dir: string,
): { manifest: DriverManifest; manifestSha256: string } | { reason: string } {
  let fd: number;
  try {
    fd = openSync(
      path.join(dir, MANIFEST_FILE_NAME),
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
  } catch (error) {
    return {
      reason: `${MANIFEST_FILE_NAME} can't be opened: ${(error as NodeJS.ErrnoException).code ?? 'error'}`,
    };
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { reason: `${MANIFEST_FILE_NAME} isn't a regular file` };
    if (stat.size > MAX_MANIFEST_BYTES) return { reason: `${MANIFEST_FILE_NAME} is over 1 MiB` };
    const buffer = Buffer.alloc(MAX_MANIFEST_BYTES + 1);
    let size = 0;
    for (let read = -1; read !== 0 && size < buffer.length; size += read)
      read = readSync(fd, buffer, size, buffer.length - size, null);
    if (size > MAX_MANIFEST_BYTES) return { reason: `${MANIFEST_FILE_NAME} is over 1 MiB` };
    const bytes = buffer.subarray(0, size);
    const parsed = DriverManifestSchema.safeParse(JSON.parse(bytes.toString('utf8')));
    if (!parsed.success)
      return { reason: `${MANIFEST_FILE_NAME} is invalid: ${parsed.error.issues[0]?.message ?? 'unknown'}` };
    // Of the bytes just read: what the install record pins (WP 5.2), with nothing else hashed or run.
    return { manifest: parsed.data, manifestSha256: createHash('sha256').update(bytes).digest('hex') };
  } catch (error) {
    return { reason: `${MANIFEST_FILE_NAME} can't be read: ${(error as Error).message}` };
  } finally {
    closeSync(fd);
  }
}

/** Why a manifest can't be used next to the built-ins and the reserved schemes, or null. */
function builtinClash(manifest: DriverManifest, builtins: DiscoveryOptions['builtins']): string | null {
  const engines = new Set(builtins.map((b) => b.engine));
  const schemes = new Set(builtins.flatMap((b) => b.urlSchemes));
  const extensions = new Set(builtins.flatMap((b) => b.fileExtensions));
  for (const { info } of manifest.engines) {
    if (engines.has(info.engine)) return `engine ${info.engine} is a built-in driver's`;
    const reserved = info.urlSchemes.find((s) => RESERVED_SCHEMES.has(s));
    if (reserved !== undefined) return `URL scheme ${reserved} is reserved`;
    const scheme = info.urlSchemes.find((s) => schemes.has(s));
    if (scheme !== undefined) return `URL scheme ${scheme} is a built-in driver's`;
    const extension = info.fileExtensions.find((e) => extensions.has(e));
    if (extension !== undefined) return `file extension ${extension} is a built-in driver's`;
  }
  return null;
}

/** Engines, URL schemes and file extensions external drivers have claimed so far, in driver id order. */
interface Claims {
  engines: Set<string>;
  schemes: Set<string>;
  extensions: Set<string>;
}

/**
 * Why this manifest's claims can't join the ones so far: an engine, URL scheme or file extension an earlier driver
 * claims, or one two of its own engines claim (review of #493, H1: the registry would throw at start). Null when none.
 */
function claimClash(manifest: DriverManifest, claims: Claims): string | null {
  const own: Claims = { engines: new Set(), schemes: new Set(), extensions: new Set() };
  const sources = [
    [claims, 'belongs to a driver whose id sorts first'],
    [own, 'is claimed by more than one of its engines'],
  ] as const;
  for (const { info } of manifest.engines) {
    for (const [taken, why] of sources) {
      if (taken.engines.has(info.engine)) return `engine ${info.engine} ${why}`;
      const scheme = info.urlSchemes.find((s) => taken.schemes.has(s));
      if (scheme !== undefined) return `URL scheme ${scheme} ${why}`;
      const extension = info.fileExtensions.find((e) => taken.extensions.has(e));
      if (extension !== undefined) return `file extension ${extension} ${why}`;
    }
    own.engines.add(info.engine);
    for (const scheme of info.urlSchemes) own.schemes.add(scheme);
    for (const extension of info.fileExtensions) own.extensions.add(extension);
  }
  return null;
}

/**
 * The first of `paths` not owned by `uid`, or writable by its group or others (POSIX; the MCP socket folder's rule),
 * with why. A missing path is left to the next check.
 */
function unsafePath(paths: readonly string[], uid: number): { file: string; why: string } | null {
  for (const file of paths) {
    let stat;
    try {
      stat = lstatSync(file);
    } catch {
      continue;
    }
    if (stat.uid !== uid) return { file, why: 'belongs to another user' };
    if ((stat.mode & 0o022) !== 0) return { file, why: 'can be changed by other users' };
  }
  return null;
}

/** Every path from `dir` (exclusive) down to `relative` inside it: its folders, then itself. */
const chainBelow = (dir: string, relative: string): string[] =>
  relative.split('/').map((_, i, parts) => path.join(dir, ...parts.slice(0, i + 1)));

/** Whether the driver can start here, and how; `label(file)` names a path for the user. */
function availability(
  manifest: DriverManifest,
  dir: string,
  opts: Pick<DiscoveryOptions, 'platform' | 'logger'> & {
    uid: number | null;
    label: (file: string) => string;
  },
): Pick<DiscoveredDriver, 'launch' | 'unavailable'> {
  const unavailable = (why: Unavailable, file?: string) => {
    opts.logger.warn('An external driver is unavailable', {
      dir,
      reason: why.message,
      ...(file ? { path: file } : {}),
    });
    return { launch: null, unavailable: why };
  };
  if (!protocolCompatible(manifest.protocol))
    return unavailable({
      reason: 'protocol',
      message: withBrand(
        `${manifest.name} ${manifest.version} speaks protocol ${manifest.protocol}; this version of {brand} speaks ${EXTERNAL_DRIVER_PROTOCOL_VERSION}.`,
      ),
    });
  const binary = opts.platform === null ? undefined : manifest.binaries[opts.platform];
  if (opts.platform === null || binary === undefined)
    return unavailable({
      reason: 'platform',
      message: `${manifest.name} ${manifest.version} has no build for this computer (${opts.platform ?? `${process.platform}-${process.arch}`}).`,
    });
  const file = path.resolve(dir, binary.path);
  if (opts.uid !== null) {
    const unsafe = unsafePath(chainBelow(dir, binary.path), opts.uid);
    if (unsafe) return unavailable(integrity(`${opts.label(unsafe.file)} ${unsafe.why}.`), unsafe.file);
  }
  const resolved = resolveLaunch(dir, binary, {
    platform: opts.platform,
    args: manifest.args ?? [],
    label: opts.label(file),
  });
  return 'launch' in resolved
    ? { launch: resolved.launch, unavailable: null }
    : unavailable(resolved.unavailable, file);
}

/**
 * The external drivers in `driversDir`: for each driver id, the highest version whose protocol this core speaks (else
 * the highest, listed `unavailable: protocol`). Skipped and logged: a folder another user owns or can change (on
 * POSIX, from the drivers folder down, before its manifest is read); a folder whose name isn't its manifest's id and
 * version; a manifest that isn't a regular file, is over 1 MiB or is invalid; an engine, URL scheme or file extension a
 * built-in claims, or the schemes http, https and file; and an engine, scheme or extension an earlier driver id (by
 * sort order) claims, or two of its own engines claim (review of #493, H1).
 */
export function discoverExternalDrivers(opts: DiscoveryOptions): DiscoveredDriver[] {
  const { driversDir, logger } = opts;
  const uid = opts.uid === undefined ? (process.getuid?.() ?? null) : opts.uid;
  const skip = (dir: string, reason: string, driverId?: string): void =>
    logger.warn('Skipping an external driver', { dir, reason, ...(driverId ? { driverId } : {}) });
  /** A folder we may read from: the user's, and writable by nobody else (always, without a uid). */
  const trusted = (dir: string): boolean => {
    const unsafe = uid === null ? null : unsafePath([dir], uid);
    if (unsafe) skip(dir, `${unsafe.file} ${unsafe.why}`);
    return unsafe === null;
  };
  const label = (file: string): string => path.relative(driversDir, file).split(path.sep).join('/');

  if (!trusted(driversDir)) return [];
  const byId = new Map<string, { manifest: DriverManifest; manifestSha256: string; dir: string }[]>();
  for (const idFolder of folders(driversDir)) {
    const idDir = path.join(driversDir, idFolder);
    if (!trusted(idDir)) continue;
    for (const versionFolder of folders(idDir)) {
      const dir = path.join(idDir, versionFolder);
      if (!trusted(dir)) continue;
      const read = readManifest(dir);
      if ('reason' in read) {
        skip(dir, read.reason);
        continue;
      }
      const { manifest, manifestSha256 } = read;
      if (manifest.id !== idFolder || manifest.version !== versionFolder) {
        skip(dir, `the folder isn't named <id>/<version> (${manifest.id}/${manifest.version})`, manifest.id);
        continue;
      }
      byId.set(manifest.id, [...(byId.get(manifest.id) ?? []), { manifest, manifestSha256, dir }]);
    }
  }

  const claims: Claims = { engines: new Set(), schemes: new Set(), extensions: new Set() };
  const found: DiscoveredDriver[] = [];
  for (const id of [...byId.keys()].sort()) {
    const versions = (byId.get(id) ?? []).sort((a, b) =>
      compareVersions(b.manifest.version, a.manifest.version),
    );
    const verdictOf = (v: (typeof versions)[number]) =>
      opts.trust?.({ id, version: v.manifest.version, manifestSha256: v.manifestSha256 }) ?? {
        ok: true as const,
      };
    const compatible = versions.filter((v) => protocolCompatible(v.manifest.protocol));
    const chosen = compatible.find((v) => verdictOf(v).ok) ?? compatible[0] ?? versions[0];
    if (!chosen) continue;
    const { manifest, manifestSha256, dir } = chosen;
    const verdict = verdictOf(chosen);
    const clash = builtinClash(manifest, opts.builtins);
    if (clash !== null) {
      skip(dir, clash, id);
      continue;
    }
    const taken = claimClash(manifest, claims);
    if (taken !== null) {
      skip(dir, taken, id);
      continue;
    }
    for (const { info } of manifest.engines) {
      claims.engines.add(info.engine);
      for (const scheme of info.urlSchemes) claims.schemes.add(scheme);
      for (const extension of info.fileExtensions) claims.extensions.add(extension);
    }
    if (!verdict.ok) {
      logger.warn('An external driver is unavailable', { dir, reason: verdict.reason });
      found.push({
        manifest,
        manifestSha256,
        dir,
        launch: null,
        unavailable: { reason: verdict.reason, message: verdict.message },
      });
      continue;
    }
    found.push({
      manifest,
      manifestSha256,
      dir,
      ...availability(manifest, dir, { platform: opts.platform, logger, uid, label }),
    });
  }
  return found;
}
