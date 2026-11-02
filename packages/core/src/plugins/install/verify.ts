import { createHash } from 'node:crypto';
import { chmod, lstat, readFile } from 'node:fs/promises';
import path from 'node:path';

import type { PluginClaims, PluginInstallProblem } from '@suite/contracts';
import {
  DriverManifestSchema,
  MANIFEST_FILE_NAME,
  protocolCompatible,
  type DriverManifest,
  type DriverPlatform,
} from '@suite/driver-api/protocol';

import { resolveInside } from '#core/util/inside-root';
import { InstallError } from '#core/util/install';
import { claimsOf, sameClaims } from '../claims';

// An unpacked .suitedriver, checked before it is placed (WP 5.2 plan §3.3 step 5): its manifest is a regular file of
// at most 1 MiB whose bytes are the ones the list pins, that parses, names the id and version asked for and claims what
// the list says; this platform's binary resolves inside the folder, is a regular file and not a link, and matches the
// manifest's SHA-256. Errors are fixed words: a manifest's text never reaches a message.

const MAX_MANIFEST_BYTES = 1024 * 1024;

const problem = (kind: PluginInstallProblem, message: string) =>
  new InstallError<PluginInstallProblem>(kind, message);
const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

export interface VerifyExpect {
  id?: string;
  version?: string;
  manifestSha256?: string;
  claims?: PluginClaims;
}

export async function verifyUnpacked(
  dir: string,
  expect: VerifyExpect,
  platform: DriverPlatform,
): Promise<{ manifest: DriverManifest; manifestSha256: string }> {
  const file = path.join(dir, MANIFEST_FILE_NAME);
  const info = await lstat(file).catch(() => null);
  if (!info?.isFile() || info.size > MAX_MANIFEST_BYTES)
    throw problem(
      'manifestMismatch',
      'The driver’s manifest is missing, isn’t a regular file, or is over 1 MiB',
    );
  const bytes = await readFile(file);
  const manifestSha256 = sha256(bytes);
  if (expect.manifestSha256 !== undefined && manifestSha256 !== expect.manifestSha256)
    throw problem('manifestMismatch', 'The driver’s manifest isn’t the one the registry lists');
  let parsed;
  try {
    parsed = DriverManifestSchema.safeParse(JSON.parse(bytes.toString('utf8')));
  } catch {
    parsed = null;
  }
  if (!parsed?.success) throw problem('manifestMismatch', 'The driver’s manifest isn’t valid');
  const manifest = parsed.data;
  if (
    (expect.id !== undefined && manifest.id !== expect.id) ||
    (expect.version !== undefined && manifest.version !== expect.version)
  )
    throw problem('manifestMismatch', 'The driver’s manifest names another driver or version');
  if (expect.claims !== undefined && !sameClaims(claimsOf(manifest), expect.claims))
    throw problem(
      'manifestMismatch',
      'The driver claims other engines, links or files than the registry lists',
    );
  if (!protocolCompatible(manifest.protocol))
    throw problem('incompatible', 'The driver speaks a protocol this version doesn’t');
  const binary = manifest.binaries[platform];
  if (!binary) throw problem('notForThisPlatform', 'The driver has no binary for this computer');
  const resolved = await resolveInside(dir, path.join(dir, binary.path)).catch(() => null);
  const binaryInfo =
    resolved?.state === 'inside' ? await lstat(path.join(dir, binary.path)).catch(() => null) : null;
  if (!binaryInfo?.isFile())
    throw problem('binaryMismatch', 'The driver’s binary is missing or isn’t a regular file');
  if (sha256(await readFile(path.join(dir, binary.path))) !== binary.sha256)
    throw problem('binaryMismatch', 'The driver’s binary doesn’t match its manifest');
  await chmod(path.join(dir, binary.path), 0o700);
  return { manifest, manifestSha256 };
}
