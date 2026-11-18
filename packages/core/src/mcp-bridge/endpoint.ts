import { createHash, randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { brand } from '@suite/brand';
import { suiteError } from '@suite/contracts';

// WP 5.18 plan §3.1.1: where the bridge listens. On macOS and Linux, a Unix socket in a folder that only this user can
// enter: the folder is the guard, checked with lstat (ours, a directory, 0700) before listen, and the socket's own
// 0600 is a second layer. On Windows, a named pipe with a new random name at every start; any local user can list
// pipe names, and a pipe can be reached over SMB, so the name guards nothing and the two-way proof does (Q13, review
// of #427). Mode and owner checks run only on macOS and Linux: Windows reports 0o666 and uid 0 for every file, so
// they would refuse everything there.

/** What the checks need to know about this computer; tests pass a fake. */
export interface HostFacts {
  platform: NodeJS.Platform;
  /** This user's uid; unused on Windows. */
  uid: number;
  tmpdir: string;
  /** `XDG_RUNTIME_DIR`, or null. */
  runtimeDir: string | null;
}

export function hostFacts(): HostFacts {
  return {
    platform: process.platform,
    uid: process.getuid?.() ?? 0,
    tmpdir: tmpdir(),
    runtimeDir: process.env['XDG_RUNTIME_DIR'] ?? null,
  };
}

/** `sun_path` holds 104 bytes on macOS and 108 on Linux, its terminating NUL included. */
const SOCKET_PATH_MAX = 103;

/** Where `bridge.json` lives, and the socket when its path is short enough. */
export const bridgeFolder = (dataDir: string): string => path.join(dataDir, 'mcp');

const notPrivate = (what: string) =>
  suiteError('IO_ERROR', `The agent bridge’s ${what} isn’t private to this user`, {
    hint: 'Remove it, then turn the agent bridge on again.',
    data: { reason: 'notPrivate' },
  });

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | null)?.code;

/**
 * Makes `folder` (and its parent) if missing, then checks with lstat that it is a directory of ours, not a link, and
 * chmods a folder of ours with group or other bits back to 0700. Throws IO_ERROR `notPrivate` for anything else. On
 * Windows it only makes the folder.
 */
export async function privateFolder(folder: string, host: HostFacts): Promise<void> {
  if (host.platform === 'win32') {
    await mkdir(folder, { recursive: true });
    return;
  }
  await mkdir(path.dirname(folder), { recursive: true });
  try {
    await mkdir(folder, { mode: 0o700 });
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error;
  }
  const stat = await lstat(folder);
  if (!stat.isDirectory() || stat.uid !== host.uid) throw notPrivate('folder');
  if ((stat.mode & 0o077) !== 0) await chmod(folder, 0o700);
}

/** Whether `folder` is already a 0700 directory of ours; it is never changed. */
async function isPrivate(folder: string, host: HostFacts): Promise<boolean> {
  try {
    const stat = await lstat(folder);
    return stat.isDirectory() && stat.uid === host.uid && (stat.mode & 0o077) === 0;
  } catch {
    return false;
  }
}

/** Where the bridge listens, and the folder made for it alone (the long-path fallback), which goes when it stops. */
export interface BridgeEndpoint {
  path: string;
  ownFolder: string | null;
}

/**
 * Prepares `<dataDir>/mcp/` and returns where the bridge listens: `bridge.sock` in it, or, when that path is too long
 * for a socket, `$XDG_RUNTIME_DIR/<exe>-mcp-<h>.sock` on Linux when that folder is ours and 0700, else
 * `<tmpdir>/<exe>-mcp-XXXXXX/bridge.sock` in a new folder made by mkdtemp and checked as `<dataDir>/mcp/` is.
 * `bridge.json` publishes the endpoint, so the fallback needn't be found again, and nobody can make it first in a
 * shared /tmp (review of #427). `<h>` is the first 12 hex digits of sha256(dataDir). On Windows,
 * `\\.\pipe\<exe>-mcp-<32 random hex>`.
 */
export async function bridgeEndpoint(dataDir: string, host: HostFacts): Promise<BridgeEndpoint> {
  const folder = bridgeFolder(dataDir);
  await privateFolder(folder, host);
  const exe = brand.executableName;
  if (host.platform === 'win32')
    return { path: `\\\\.\\pipe\\${exe}-mcp-${randomBytes(16).toString('hex')}`, ownFolder: null };
  const inFolder = path.join(folder, 'bridge.sock');
  if (Buffer.byteLength(inFolder) <= SOCKET_PATH_MAX) return { path: inFolder, ownFolder: null };
  const h = createHash('sha256').update(dataDir).digest('hex').slice(0, 12);
  if (host.platform === 'linux' && host.runtimeDir !== null && (await isPrivate(host.runtimeDir, host))) {
    const socket = path.join(host.runtimeDir, `${exe}-mcp-${h}.sock`);
    if (Buffer.byteLength(socket) <= SOCKET_PATH_MAX) return { path: socket, ownFolder: null };
  }
  const fallback = await mkdtemp(path.join(host.tmpdir, `${exe}-mcp-`));
  try {
    await privateFolder(fallback, host);
  } catch (error) {
    rmSync(fallback, { recursive: true, force: true });
    throw error;
  }
  return { path: path.join(fallback, 'bridge.sock'), ownFolder: fallback };
}

/**
 * Before listen: a socket that a crash left at `endpoint` is removed when lstat says it is a socket of ours. Anything
 * else there is refused (IO_ERROR `notPrivate`) and left alone. Nothing to do on Windows.
 */
export async function clearStaleSocket(endpoint: string, host: HostFacts): Promise<void> {
  if (host.platform === 'win32') return;
  let stat;
  try {
    stat = await lstat(endpoint);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return;
    throw error;
  }
  if (!stat.isSocket() || stat.uid !== host.uid) throw notPrivate('socket');
  await unlink(endpoint);
}

/** After listen: the socket 0600, a second layer behind its folder. */
export async function restrictSocket(endpoint: string, host: HostFacts): Promise<void> {
  if (host.platform !== 'win32') await chmod(endpoint, 0o600);
}

/** On stop: the socket file goes, and the fallback's folder with it; synchronous, so a closing core finishes it. */
export function removeEndpoint(endpoint: BridgeEndpoint, host: HostFacts): void {
  if (host.platform === 'win32') return;
  rmSync(endpoint.path, { force: true });
  if (endpoint.ownFolder !== null) rmSync(endpoint.ownFolder, { recursive: true, force: true });
}
