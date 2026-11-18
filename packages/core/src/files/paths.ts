import type { BigIntStats } from 'node:fs';
import { lstat, readlink, realpath } from 'node:fs/promises';
import path from 'node:path';

import { suiteError } from '@suite/contracts';

import type { CorePaths } from '../services';
import { changedFile, errnoCode, fileError, invalidFile } from './errors';
import { chainOf, identityFrom, identityOf, type Link } from './identity';

// Database 1.x §6.4: SQL files, and the paths the transfer and import/export methods take (ROB-99), never lead into
// {brand}'s own data, temp, logs or install folders, also through a symlink or another path to the same folder
// (identity.ts).

/** The path functions of `platform`, so a check can be tested for another one. */
export const pathOf = (platform: NodeJS.Platform) => (platform === 'win32' ? path.win32 : path.posix);
/** macOS and Windows file systems ignore case by default, so the folder check does too. */
export const foldsCase = (platform: NodeJS.Platform): boolean =>
  platform === 'darwin' || platform === 'win32';
/** `text` as `platform`'s file system compares it: lower case where it folds case (foldsCase). */
export const foldCase = (text: string, platform: NodeJS.Platform = process.platform): string =>
  foldsCase(platform) ? text.toLowerCase() : text;

const within = (folder: string, candidate: string): boolean => {
  const [root, target] = [foldCase(folder), foldCase(candidate)];
  return target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
};

/**
 * Lower case for ASCII letters only (re-check of #106 (ROB-121)): toLowerCase() also folds others into ASCII, as the
 * Kelvin sign (U+212A) into `k`, and a host or device named with one is another host or device.
 */
const foldAscii = (text: string): string => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

/**
 * A macOS folder name folded at least as far as APFS folds it (ROB-138): APFS compares names after normalization and
 * case folding, so non-ASCII letters can spell an ASCII name, as the Kelvin sign spells the K of Network, ſ the s of
 * Servers and ﬆ the st of System, which JavaScript's /i misses. Compatibility forms, marks and ignorable characters
 * fold away too: folding further only makes more paths count as remote, which fails closed.
 */
export const looseName = (name: string): string =>
  name
    .normalize('NFKD')
    .toUpperCase()
    .toLowerCase()
    .replace(/[\p{M}\p{Default_Ignorable_Code_Point}]/gu, '');

/**
 * The automounter's folders a host's name follows, as folder names: /net, and on macOS also /Network/Servers (its
 * -fstab map, which mounts the host's shares there), both also on the data volume, where recent macOS mounts them
 * (ROB-138).
 */
const NET_FOLDERS = [['net']];
const DARWIN_NET_FOLDERS = [
  ['net'],
  ['network', 'servers'],
  ['system', 'volumes', 'data', 'net'],
  ['system', 'volumes', 'data', 'network', 'servers'],
];

/**
 * The host a resolved POSIX path names in one of the automounter's folders: the folder name after one, compared by
 * looseName on macOS and as it is elsewhere.
 */
function automountedHost(resolved: string, platform: NodeJS.Platform): string | undefined {
  const names = resolved.split('/').slice(1);
  const darwin = platform === 'darwin';
  const folders = darwin ? DARWIN_NET_FOLDERS : NET_FOLDERS;
  const fold = darwin ? looseName : (name: string) => name;
  const folder = folders.find(
    (parts) => names.length > parts.length && parts.every((part, index) => fold(names[index]!) === part),
  );
  return folder === undefined ? undefined : names[folder.length];
}

/**
 * Where a path's disk access goes when that isn't a local folder, as a key, judged on `path.resolve(file)`: the text the
 * disk access uses (review of #106: `\\?\C:\..\UNC\host` and `/tmp/../net/host` resolve into remote paths). On
 * Windows `unc:<host>` for a UNC path in any spelling, and `device:<folder>` for any other `\\?\` or `\\.\` path
 * but a drive's (GLOBALROOT, Global, a volume, a device: MUP can route those to a share too), which only a grant in
 * that very folder shares. Elsewhere `net:<host>` in one of the automounter's folders (automountedHost). Hosts fold
 * ASCII only. Null for a local path.
 */
export function remoteLocation(file: string, platform: NodeJS.Platform = process.platform): string | null {
  const resolved = pathOf(platform).resolve(file);
  if (platform === 'win32') {
    const host = (/^\\\\[?.]\\UNC\\([^\\]+)/i.exec(resolved) ??
      /^\\\\(?![?.]\\)([^\\]+)/.exec(resolved))?.[1];
    if (host !== undefined) return `unc:${foldAscii(host)}`;
    const device = /^\\\\[?.]\\/.test(resolved) && !/^\\\\[?.]\\[a-z]:(\\|$)/i.test(resolved);
    return device ? `device:${foldAscii(path.win32.dirname(resolved))}` : null;
  }
  const host = automountedHost(resolved, platform);
  return host === undefined ? null : `net:${foldAscii(host)}`;
}

/** Whether to follow a link into a remote location (remoteLocation's key): realPathOf refuses one this says no to. */
export type RemoteAllowed = (location: string) => boolean;

/** The most links one path may pass through (Linux's MAXSYMLINKS); more is ELOOP. */
const MAX_LINKS = 40;

/**
 * Whether a resolved POSIX path is in a folder whose paths lead anywhere: /proc, whose magic links (/proc/self/root,
 * …/cwd, …/fd/N) do, and on macOS /.vol, where /.vol/<device>/<file id> names any folder by its id, and a lookup
 * from there goes into whatever is mounted on the way, the automounter's /net too (ROB-138).
 */
export function inMagicFolder(file: string, platform: NodeJS.Platform): boolean {
  if (platform === 'win32') return false;
  const first = file.split('/')[1];
  return first === 'proc' || (platform === 'darwin' && first !== undefined && looseName(first) === '.vol');
}

/** Whether a link may lead to `file`: not in /proc or /.vol, and not in a remote location `remoteAllowed` refuses. */
function mayLeadTo(file: string, remoteAllowed: RemoteAllowed, platform: NodeJS.Platform): boolean {
  const location = remoteLocation(file, platform);
  return !inMagicFolder(file, platform) && (location === null || remoteAllowed(location));
}

/** INVALID_INPUT `notChosen`: a link on the way to `target` leads where it may not. */
const leadsAway = (target: string) =>
  invalidFile(
    'notChosen',
    `${path.basename(target)} leads to a network or system location that wasn't chosen`,
  );

/**
 * Where the walk starts: the path's root, and on Windows the share of a `\\?\UNC\` or `\\.\UNC\` path (path.parse
 * stops at `\\?\UNC\`), as it is for a `\\host\share\` path. A server alone is never looked at.
 */
function rootOf(file: string, platform: NodeJS.Platform): string {
  const share = platform === 'win32' ? /^\\\\[?.]\\UNC\\[^\\]+\\[^\\]+\\?/i.exec(file)?.[0] : undefined;
  return share ?? pathOf(platform).parse(file).root;
}

/** What the link walk needs of the platform and the file system; tests give their own. */
export interface LinkIo {
  platform: NodeJS.Platform;
  lstat(file: string): Promise<{ isSymbolicLink(): boolean }>;
  readlink(file: string): Promise<string>;
}

const hostIo: LinkIo = { platform: process.platform, lstat, readlink };

/**
 * `target` with each link on its way followed, as text, up to its first missing part (re-check of #106 (ROB-121)). The
 * parts are lstat'ed from the root down, and a link's target, joined to the parts after it, is checked before anything
 * there is touched: INVALID_INPUT `notChosen` when it is in /proc or /.vol (inMagicFolder), or in a remote location
 * `remoteAllowed` refuses. A link to / at /proc/self/root or at macOS's /Volumes/<startup disk> otherwise lets a
 * local-looking path reach /net/<host>/…, which realpath follows and the automounter mounts. A path in /proc or /.vol
 * is refused before any disk access.
 */
export async function followLinks(
  target: string,
  remoteAllowed: RemoteAllowed,
  io: LinkIo = hostIo,
): Promise<string> {
  const paths = pathOf(io.platform);
  let current = paths.resolve(target);
  if (inMagicFolder(current, io.platform)) throw leadsAway(target);
  let links = 0;
  for (;;) {
    const root = rootOf(current, io.platform);
    const parts = current
      .slice(root.length)
      .split(paths.sep)
      .filter((part) => part !== '');
    let next: string | null = null;
    for (let index = 0; index < parts.length && next === null; index++) {
      const at = paths.join(root, ...parts.slice(0, index + 1));
      let link: string | null;
      try {
        // Windows reports a junction as a link too.
        link = (await io.lstat(at)).isSymbolicLink() ? await io.readlink(at) : null;
      } catch (error) {
        if (errnoCode(error) === 'ENOENT' || errnoCode(error) === 'ENOTDIR') return current;
        throw fileError(error, target, 'opened');
      }
      if (link === null) continue;
      if (++links > MAX_LINKS) throw fileError({ code: 'ELOOP' }, target, 'opened');
      // A Windows target in the kernel's \??\ spelling is the \\?\ path it names (a device, a share), never a folder
      // named ?? on this drive.
      if (io.platform === 'win32') link = link.replace(/^\\\?\?\\/, '\\\\?\\');
      // `..` in the target is folded as text, not by the disk. That is safe: the walked text is what the checks, realpath
      // and every caller then use.
      next = paths.resolve(paths.dirname(at), link, ...parts.slice(index + 1));
    }
    if (next === null) return current;
    if (!mayLeadTo(next, remoteAllowed, io.platform)) throw leadsAway(target);
    current = next;
  }
}

/**
 * The real path of an absolute path; for one that doesn't exist (yet), its nearest existing folder's plus the rest.
 * Fails closed: a path that can't be resolved (a link loop, a folder it can't search) is IO_ERROR, never checked
 * unresolved. Links on the way are followed one by one first (followLinks), so one into /proc or /.vol, or into a
 * remote location `remoteAllowed` refuses, is INVALID_INPUT `notChosen` before it is touched; realpath then normalizes
 * the path that has none left. The real path is checked again, so a link swapped in between the walk and realpath
 * can't lead there unseen either.
 */
export async function realPathOf(
  target: string,
  remoteAllowed: RemoteAllowed = () => false,
): Promise<string> {
  const missing: string[] = [];
  let current = await followLinks(target, remoteAllowed);
  let real: string;
  for (;;) {
    try {
      real = path.join(await realpath(current), ...missing.reverse());
      break;
    } catch (error) {
      const parent = path.dirname(current);
      if ((errnoCode(error) !== 'ENOENT' && errnoCode(error) !== 'ENOTDIR') || parent === current)
        throw fileError(error, target, 'opened');
      missing.push(path.basename(current));
      current = parent;
    }
  }
  if (!mayLeadTo(real, remoteAllowed, process.platform)) throw leadsAway(target);
  return real;
}

/** A folder by its real path and its identity. */
async function folderOf(folder: string): Promise<Link> {
  // The core chose its own folders: where they lead (a home folder on /net, say) must not make every path fail.
  const real = await realPathOf(path.resolve(folder), () => true);
  return { path: real, id: await identityOf(real) };
}

/** Whether the path `chain` leads to is `folder` or inside it, by real path or by the identity of any folder on it. */
const inside = (folder: Link, chain: readonly Link[]): boolean =>
  within(folder.path, chain[0]!.path) || (folder.id !== null && chain.some((link) => link.id === folder.id));

/**
 * Folders that hold earlier cores' temp folders: the core's temp folder is <tmp>/suite-<pid>, so its parent, and on
 * POSIX also /tmp and /var/tmp, where a core run with another TMPDIR left its own.
 */
const TEMP_PARENTS = process.platform === 'win32' ? [] : ['/tmp', '/var/tmp'];

/**
 * Whether the path is in a folder named like the temp folder up to its process id, in one of the temp parents: this
 * covers every earlier core's (a crashed one leaves its folder, and a tool's option file there can hold a password)
 * and the importers' suite-* folders. False when the temp folder's name ends in no number.
 */
async function inTempSibling(chain: readonly Link[], tempDir: string): Promise<boolean> {
  const prefix = /^(.+-)\d+$/.exec(path.basename(tempDir))?.[1];
  if (prefix === undefined) return false;
  const parents = await Promise.all(
    [path.dirname(path.resolve(tempDir)), ...TEMP_PARENTS].map((folder) => folderOf(folder)),
  );
  return chain.slice(0, -1).some((link, index) => {
    if (!foldCase(path.basename(link.path)).startsWith(foldCase(prefix))) return false;
    const parent = chain[index + 1]!;
    return parents.some(
      (temp) => foldCase(temp.path) === foldCase(parent.path) || (temp.id !== null && temp.id === parent.id),
    );
  });
}

/** INVALID_INPUT unless absolute: the core has no working folder a relative path could mean (as results.saveCell). */
export function requireAbsolute(input: string): void {
  if (!path.isAbsolute(input)) throw suiteError('INVALID_INPUT', 'The file path must be absolute');
}

/**
 * The identity of the file at `real` itself (lstat), never of what a link there leads to; null when nothing is there.
 * realpath resolved every link, so a link there now was swapped in since: IO_ERROR EAGAIN (re-check of #78).
 */
async function ownIdentityOf(real: string, name: string): Promise<string | null> {
  let info: BigIntStats;
  try {
    info = await lstat(real, { bigint: true });
  } catch {
    return null;
  }
  if (info.isSymbolicLink()) throw changedFile(name);
  return identityFrom(info);
}

/** A path resolveFile checked: as given (path.resolve'd), its real path, and the file's own identity then. */
export interface ResolvedFile {
  path: string;
  real: string;
  id: string | null;
}

/**
 * The input as an absolute path (path.resolve: a symlink's own path, not its target) and its real path, for the
 * checks and the write, and the file's own identity now (null: nothing there), so a read can tell the file it opens is
 * the one checked. INVALID_INPUT `appData` when the real path is inside the data, temp, logs, install or resources
 * folder, or an earlier core's temp folder, by path or by folder identity.
 */
export async function resolveFile(
  input: string,
  paths: CorePaths,
  remoteAllowed?: RemoteAllowed,
): Promise<ResolvedFile> {
  requireAbsolute(input);
  const resolved = path.resolve(input);
  const name = path.basename(resolved);
  const real = await realPathOf(resolved, remoteAllowed);
  const [id, above, folders] = await Promise.all([
    ownIdentityOf(real, name),
    chainOf(path.dirname(real)),
    Promise.all(
      [paths.dataDir, paths.tempDir, paths.logsDir, ...(paths.appDirs ?? [])].map((folder) =>
        folderOf(folder),
      ),
    ),
  ]);
  const chain = [{ path: real, id }, ...above];
  if (folders.some((folder) => inside(folder, chain)) || (await inTempSibling(chain, paths.tempDir)))
    throw invalidFile('appData', `${name} is in one of the app's own folders`);
  return { path: resolved, real, id };
}
