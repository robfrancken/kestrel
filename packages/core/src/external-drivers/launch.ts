import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, realpathSync, type Stats } from 'node:fs';
import { lstat } from 'node:fs/promises';
import path from 'node:path';

import { suiteError, type DriverInfo } from '@suite/contracts';
import type { DriverPlatform } from '@suite/driver-api/protocol';

// How an external driver starts (WP 5.1 §3.1.1, §3.2.1). Discovery checks the binary's path without reading it: it
// resolves inside the driver's folder, is a regular file and not a symlink, and is executable (an .exe on Windows).
// The host hashes it against the manifest before every start (verifyBinary), so a binary changed after listing never
// runs.

/** What the host spawns: `command` with `args`, from `cwd`, once its SHA-256 matches. Never through a shell. */
export interface LaunchSpec {
  command: string;
  args: string[];
  cwd: string;
  sha256: string;
  /** How messages for the user name the binary: its path inside the drivers folder, never the full path. */
  label: string;
}

export type Unavailable = NonNullable<DriverInfo['unavailable']>;

export const integrity = (message: string): Unavailable => ({ reason: 'integrity', message });

/** Whether `child` is `parent` or inside it. */
const inside = (parent: string, child: string): boolean => {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

/**
 * The launch for a manifest's binary in `dir`, or why it can't start (`integrity`). `platform` decides the
 * executable rule: an .exe on Windows, the execute bit elsewhere. `label` names the binary in messages (its path
 * inside the drivers folder; the manifest's path by default). Reads no file's contents.
 */
export function resolveLaunch(
  dir: string,
  binary: { path: string; sha256: string },
  opts: { platform: DriverPlatform; args: readonly string[]; label?: string },
): { launch: LaunchSpec } | { unavailable: Unavailable } {
  const file = path.resolve(dir, binary.path);
  const label = opts.label ?? binary.path;
  let stat: Stats;
  let real: string;
  try {
    stat = lstatSync(file);
    real = realpathSync(file);
    if (!inside(realpathSync(dir), real))
      return { unavailable: integrity(`The driver's binary ${label} is outside its folder.`) };
  } catch {
    return { unavailable: integrity(`The driver's binary ${label} is missing.`) };
  }
  if (stat.isSymbolicLink() || !stat.isFile())
    return { unavailable: integrity(`The driver's binary ${label} isn't a regular file.`) };
  const windows = opts.platform.startsWith('win32-');
  if (windows ? !real.toLowerCase().endsWith('.exe') : (stat.mode & 0o111) === 0)
    return {
      unavailable: integrity(
        windows
          ? `The driver's binary ${label} isn't an .exe.`
          : `The driver's binary ${label} isn't executable.`,
      ),
    };
  return { launch: { command: real, args: [...opts.args], cwd: dir, sha256: binary.sha256, label } };
}

/**
 * Hashes the binary just before a start and compares it with the manifest. Rejects UNSUPPORTED
 * (`data.reason: 'integrity'`) when it changed, is no longer a regular file, or is gone.
 */
export async function verifyBinary(launch: LaunchSpec): Promise<void> {
  const refuse = (message: string) => suiteError('UNSUPPORTED', message, { data: { reason: 'integrity' } });
  const stat = await lstat(launch.command).catch(() => null);
  if (stat === null) throw refuse(`The driver's binary ${launch.label} is missing.`);
  if (!stat.isFile()) throw refuse(`The driver's binary ${launch.label} isn't a regular file.`);
  const hash = createHash('sha256');
  try {
    for await (const chunk of createReadStream(launch.command)) hash.update(chunk as Buffer);
  } catch {
    throw refuse(`The driver's binary ${launch.label} can't be read.`);
  }
  if (hash.digest('hex') !== launch.sha256)
    throw refuse(`The driver's binary ${launch.label} doesn't match its manifest's SHA-256.`);
}
