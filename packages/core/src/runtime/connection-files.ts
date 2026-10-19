import path from 'node:path';

import { suiteError, type ConnectionConfig, type SshAuthMethod, type SshHop } from '@suite/contracts';

import { pathOf, realPathOf, remoteLocation } from '../files/paths';
import { notChosen, type SavedPathGrants } from '../files/saved-grants';

// ROB-121: a connection opens, tests, tunnels and backs up with only the files the user chose for it in one of main's
// dialogs: its SQLite file as a `database`, its TLS files and SSH hop keys as `key`s. Records reach the store in many
// ways (imports, URLs, duplicates), so each path is checked where it is used, once per open or test, and the driver,
// @suite/ssh and the dump tools get its checked real path: their own `~` expansion then has nothing to do. Only what
// the connection will use is checked. A leftover path in a field it doesn't use never blocks it, and is dropped so it
// can't be handed on unchecked. A socket is a destination, not a file: it needs no grant, but it must be local.

/** What requireConnectionFiles reads of a saved connection, or of a draft (connections.test). */
export type ConnectionFiles = Pick<ConnectionConfig, 'host' | 'socketPath' | 'file' | 'ssl' | 'ssh'>;

/** SQLite `file` values that name no file: the driver opens a private in-memory database, or refuses an empty one. */
const NOT_FILES: ReadonlySet<string> = new Set(['', ':memory:']);

/** The sign-ins that read a hop's key file, as @suite/ssh plans them. */
const READS_KEY: ReadonlySet<SshAuthMethod> = new Set(['auto', 'key']);

/**
 * `config` with every file it will use replaced by its checked real path: the SQLite `file` (but `:memory:`), the TLS
 * files unless `ssl.mode` is `disable`, and the hop keys a sign-in reads (requireHopKeys). TLS files it won't use are
 * dropped. Without SSH, a socket path, or a Postgres host naming a socket's folder, must be local (requireLocalSocket);
 * through SSH neither is used here. INVALID_INPUT `notChosen`, naming the first file a grant doesn't cover.
 */
export async function requireConnectionFiles<T extends ConnectionFiles>(
  config: T,
  grants: SavedPathGrants,
): Promise<T> {
  if ((config.ssh?.hops ?? []).length === 0) {
    if (config.socketPath) await requireLocalSocket(config.socketPath);
    // Postgres reads a host that starts with `/` as a socket's folder, as libpq does.
    if (config.host?.startsWith('/')) await requireLocalSocket(config.host);
  }
  const file =
    config.file === null || NOT_FILES.has(config.file)
      ? config.file
      : await grants.require('database', config.file);
  const tls = config.ssl.mode !== 'disable';
  const tlsFile = async (input: string | null): Promise<string | null> =>
    tls && input !== null ? requireKey(input, grants) : null;
  const ssl = {
    ...config.ssl,
    caFile: await tlsFile(config.ssl.caFile),
    certFile: await tlsFile(config.ssl.certFile),
    keyFile: await tlsFile(config.ssl.keyFile),
  };
  const ssh = config.ssh ? { ...config.ssh, hops: await requireHopKeys(config.ssh.hops, grants) } : null;
  return { ...config, file, ssl, ssh };
}

/**
 * `hops` with the key file of each hop whose sign-in reads one replaced by its checked real path (requireKey), and
 * every other one dropped. A `%` in the real path is written `%%`, which @suite/ssh's token expansion reads as `%`.
 * The keys ~/.ssh/config's IdentityFile entries and the default keys name stay @suite/ssh's own lookup, as with the
 * ssh command. Servers' hops are checked with it too.
 */
export async function requireHopKeys(hops: readonly SshHop[], grants: SavedPathGrants): Promise<SshHop[]> {
  const checked: SshHop[] = [];
  for (const hop of hops) {
    const keyFile =
      hop.keyFile !== null && READS_KEY.has(hop.auth)
        ? (await requireKey(hop.keyFile, grants)).replaceAll('%', '%%')
        : null;
    checked.push({ ...hop, keyFile });
  }
  return checked;
}

/**
 * The checked real path of a saved key. A `%` is refused first, touching nothing (notChosen): @suite/ssh expands
 * ssh_config tokens (`%d`, `%h`, …) in a key path after the check, so it would read another file. No picker writes
 * one.
 */
async function requireKey(input: string, grants: SavedPathGrants): Promise<string> {
  if (input.includes('%')) throw notChosen('key', path.basename(input));
  return grants.require('key', input);
}

/** Plan §2.11: no `data.reason` of its own, so no contract change. */
const notLocal = () => suiteError('INVALID_INPUT', 'The socket path must be a local socket or pipe');

/**
 * Whether `socketPath` is a pipe on this computer: `\\.\pipe\<name>`. Windows reads `/` as `\` there and folds `.`,
 * `..` and trailing dots and spaces away before it opens the path, so a name with any of those could leave the pipe
 * namespace (`\\.\pipe\..\UNC\host\…`).
 */
function isLocalPipe(socketPath: string): boolean {
  const name = /^\\\\\.\\pipe\\(.+)$/i.exec(socketPath)?.[1];
  return name !== undefined && !name.includes('/') && name.split('\\').every((part) => !/^[. ]*$/.test(part));
}

/**
 * Plan §2.11: the driver speaks its protocol to a socket, as to host:port, so a socket needs no grant; but it must be
 * on this computer. On Windows a local pipe (a `\\host\pipe\x` would make net.connect open SMB and send the user's
 * NTLM hash); elsewhere an absolute path outside /net and /proc whose links lead into neither (realPathOf, remote
 * refused). One that isn't there yet is fine: the server may not be up. Otherwise INVALID_INPUT, before any I/O when
 * the text already says so.
 */
export async function requireLocalSocket(
  socketPath: string,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  if (platform === 'win32') {
    if (!isLocalPipe(socketPath)) throw notLocal();
    return;
  }
  if (!pathOf(platform).isAbsolute(socketPath) || remoteLocation(socketPath, platform) !== null)
    throw notLocal();
  try {
    // A path in /proc is refused before any disk access, and a link into /net or /proc before it is followed.
    await realPathOf(socketPath);
  } catch {
    throw notLocal();
  }
}
