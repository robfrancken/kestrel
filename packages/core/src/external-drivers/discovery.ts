import { lstatSync, readdirSync, readFileSync } from 'node:fs';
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
// is listed with why (`unavailable`), so the engine picker can say so.

/** The largest manifest read: anything bigger is skipped unread. */
const MAX_MANIFEST_BYTES = 1024 * 1024;

export interface DiscoveredDriver {
  manifest: DriverManifest;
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

/** The folder's manifest, or why it was skipped. */
function readManifest(dir: string): { manifest: DriverManifest } | { reason: string } {
  const file = path.join(dir, MANIFEST_FILE_NAME);
  try {
    const stat = lstatSync(file);
    if (!stat.isFile()) return { reason: `${MANIFEST_FILE_NAME} isn't a regular file` };
    if (stat.size > MAX_MANIFEST_BYTES) return { reason: `${MANIFEST_FILE_NAME} is over 1 MiB` };
    const parsed = DriverManifestSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    if (!parsed.success)
      return { reason: `${MANIFEST_FILE_NAME} is invalid: ${parsed.error.issues[0]?.message ?? 'unknown'}` };
    return { manifest: parsed.data };
  } catch (error) {
    return { reason: `${MANIFEST_FILE_NAME} can't be read: ${(error as Error).message}` };
  }
}

/** Why a manifest can't be used next to the built-ins, or null. */
function builtinClash(manifest: DriverManifest, builtins: DiscoveryOptions['builtins']): string | null {
  const engines = new Set(builtins.map((b) => b.engine));
  const schemes = new Set(builtins.flatMap((b) => b.urlSchemes));
  const extensions = new Set(builtins.flatMap((b) => b.fileExtensions));
  for (const { info } of manifest.engines) {
    if (engines.has(info.engine)) return `engine ${info.engine} is a built-in driver's`;
    const scheme = info.urlSchemes.find((s) => schemes.has(s));
    if (scheme !== undefined) return `URL scheme ${scheme} is a built-in driver's`;
    const extension = info.fileExtensions.find((e) => extensions.has(e));
    if (extension !== undefined) return `file extension ${extension} is a built-in driver's`;
  }
  return null;
}

/**
 * The first path of `paths` not owned by `uid`, or writable by its group or others, with why (POSIX; the MCP socket
 * folder's rule). A missing path is left to resolveLaunch.
 */
function unsafeOwnership(paths: readonly string[], uid: number): Unavailable | null {
  for (const file of paths) {
    let stat;
    try {
      stat = lstatSync(file);
    } catch {
      continue;
    }
    if (stat.uid !== uid) return integrity(`${file} belongs to another user.`);
    if ((stat.mode & 0o022) !== 0) return integrity(`${file} can be changed by other users.`);
  }
  return null;
}

/** Whether the driver can start here, and how. */
function availability(
  manifest: DriverManifest,
  dir: string,
  opts: Pick<DiscoveryOptions, 'platform'> & { uid: number | null },
): Pick<DiscoveredDriver, 'launch' | 'unavailable'> {
  const unavailable = (why: Unavailable) => ({ launch: null, unavailable: why });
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
  if (opts.uid !== null) {
    const unsafe = unsafeOwnership([path.dirname(dir), dir, path.resolve(dir, binary.path)], opts.uid);
    if (unsafe) return unavailable(unsafe);
  }
  const resolved = resolveLaunch(dir, binary, { platform: opts.platform, args: manifest.args ?? [] });
  return 'launch' in resolved
    ? { launch: resolved.launch, unavailable: null }
    : unavailable(resolved.unavailable);
}

/**
 * The external drivers in `driversDir`: for each driver id, the highest version whose protocol this core speaks (else
 * the highest, listed `unavailable: protocol`). A folder whose name isn't its manifest's id and version, a manifest
 * over 1 MiB or invalid, an engine, URL scheme or file extension a built-in claims, and an engine an earlier driver id
 * (by sort order) claims are skipped and logged.
 */
export function discoverExternalDrivers(opts: DiscoveryOptions): DiscoveredDriver[] {
  const { driversDir, logger } = opts;
  const uid = opts.uid === undefined ? (process.getuid?.() ?? null) : opts.uid;
  const skip = (dir: string, reason: string, driverId?: string): void =>
    logger.warn('Skipping an external driver', { dir, reason, ...(driverId ? { driverId } : {}) });

  const byId = new Map<string, { manifest: DriverManifest; dir: string }[]>();
  for (const idFolder of folders(driversDir))
    for (const versionFolder of folders(path.join(driversDir, idFolder))) {
      const dir = path.join(driversDir, idFolder, versionFolder);
      const read = readManifest(dir);
      if ('reason' in read) {
        skip(dir, read.reason);
        continue;
      }
      const { manifest } = read;
      if (manifest.id !== idFolder || manifest.version !== versionFolder) {
        skip(dir, `the folder isn't named <id>/<version> (${manifest.id}/${manifest.version})`, manifest.id);
        continue;
      }
      byId.set(manifest.id, [...(byId.get(manifest.id) ?? []), { manifest, dir }]);
    }

  const claimed = new Set<string>();
  const found: DiscoveredDriver[] = [];
  for (const id of [...byId.keys()].sort()) {
    const versions = (byId.get(id) ?? []).sort((a, b) =>
      compareVersions(b.manifest.version, a.manifest.version),
    );
    const chosen = versions.find((v) => protocolCompatible(v.manifest.protocol)) ?? versions[0];
    if (!chosen) continue;
    const { manifest, dir } = chosen;
    const clash = builtinClash(manifest, opts.builtins);
    if (clash !== null) {
      skip(dir, clash, id);
      continue;
    }
    const taken = manifest.engines.find((engine) => claimed.has(engine.info.engine));
    if (taken) {
      skip(dir, `engine ${taken.info.engine} belongs to a driver whose id sorts first`, id);
      continue;
    }
    for (const engine of manifest.engines) claimed.add(engine.info.engine);
    found.push({ manifest, dir, ...availability(manifest, dir, { platform: opts.platform, uid }) });
  }
  return found;
}
