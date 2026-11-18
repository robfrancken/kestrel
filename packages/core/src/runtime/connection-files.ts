import { stat } from 'node:fs/promises';

import {
  suiteError,
  type ConnectionConfig,
  type DriverInfo,
  type EngineId,
  type SshAuthMethod,
  type SshHop,
  type TunnelConfig,
} from '@suite/contracts';

import { pathOf, realPathOf, remoteLocation } from '../files/paths';
import type { SavedPathGrants } from '../files/saved-grants';
import type { DriverRegistry } from '../services';

// ROB-121: a connection opens, tests, tunnels and backs up with only the files the user chose for it in one of main's
// dialogs: its SQLite file as a `database`, its TLS files, SSH hop keys and a Kubernetes tunnel's kubeconfig as `key`s. Records reach the store in many
// ways (imports, URLs, duplicates), so each path is checked where it is used, once per open or test, and the driver,
// @suite/ssh and the dump tools get its checked real path: their own `~` expansion then has nothing to do. Only what
// the connection will use is checked. A leftover path in a field it doesn't use (a `file` on a Postgres record after
// an engine switch, a TLS file with TLS off) never blocks it, and is dropped so it can't be handed on unchecked. A
// socket is a destination, not a file: it needs no grant, but it must be local.

/** What requireConnectionFiles reads of a saved connection, or of a draft (connections.test). */
export type ConnectionFiles = Pick<
  ConnectionConfig,
  'host' | 'socketPath' | 'file' | 'ssl' | 'ssh' | 'tunnel'
>;

/** SQLite `file` values that name no file: the driver opens a private in-memory database, or refuses an empty one. */
const NOT_FILES: ReadonlySet<string> = new Set(['', ':memory:']);

/** The sign-ins that read a hop's key file, as @suite/ssh plans them. */
const READS_KEY: ReadonlySet<SshAuthMethod> = new Set(['auto', 'key']);

/** Whether a driver opens a database file: its form has a `file` field (SQLite). */
export const usesFile = (driver: Pick<DriverInfo, 'fields'>): boolean =>
  driver.fields.some((field) => field.key === 'file');

/**
 * Whether a connection on `engine` opens a database file (usesFile), where only its record is at hand (backup,
 * restore); false for an engine no driver provides.
 */
export const engineUsesFile = (drivers: Pick<DriverRegistry, 'list'>, engine: EngineId): boolean =>
  drivers.list().some((info) => info.engine === engine && usesFile(info));

/**
 * `config` with every file it will use replaced by its checked real path: the `file` of a driver that opens one
 * (usesFile; but `:memory:`), the TLS files unless `ssl.mode` is `disable`, and the hop keys a sign-in reads
 * (requireHopKeys). A `file` or TLS files it won't use are dropped. Without SSH, a socket path, or a Postgres host
 * naming a socket's folder, must be local (requireLocalSocket); through SSH neither is used here. INVALID_INPUT
 * `notChosen`, naming the first file a grant doesn't cover.
 */
export async function requireConnectionFiles<T extends ConnectionFiles>(
  config: T,
  grants: SavedPathGrants,
  driver: Pick<DriverInfo, 'fields'>,
): Promise<T> {
  if ((config.ssh?.hops ?? []).length === 0) {
    if (config.socketPath) await requireLocalSocket(config.socketPath);
    // Postgres reads a host that starts with `/` as a socket's folder, as libpq does.
    if (config.host?.startsWith('/')) await requireLocalSocket(config.host);
  }
  const file = !usesFile(driver)
    ? null
    : config.file === null || NOT_FILES.has(config.file)
      ? config.file
      : await grants.require('database', config.file);
  const tls = config.ssl.mode !== 'disable';
  const tlsFile = async (input: string | null): Promise<string | null> =>
    tls && input !== null ? grants.require('key', input) : null;
  const ssl = {
    ...config.ssl,
    caFile: await tlsFile(config.ssl.caFile),
    certFile: await tlsFile(config.ssl.certFile),
    keyFile: await tlsFile(config.ssl.keyFile),
  };
  const ssh = config.ssh ? { ...config.ssh, hops: await requireHopKeys(config.ssh.hops, grants) } : null;
  const tunnel = await requireTunnelFiles(config.tunnel ?? null, grants);
  return { ...config, file, ssl, ssh, ...(config.tunnel === undefined ? {} : { tunnel }) };
}

/** A Kubernetes tunnel with its kubeconfig's checked real path (WP 5.19); any other tunnel as it is. */
async function requireTunnelFiles(
  tunnel: TunnelConfig | null,
  grants: SavedPathGrants,
): Promise<TunnelConfig | null> {
  if (tunnel?.kind !== 'kubernetes' || tunnel.kubeconfig === null) return tunnel;
  return { ...tunnel, kubeconfig: await grants.require('key', tunnel.kubeconfig) };
}

/** The `options.create` words the file drivers read as on (driver-sqlite's and driver-duckdb's options). */
const CREATE_ON: ReadonlySet<string> = new Set(['1', 'true', 'on', 'yes']);

/** Whether a connection's options ask its file driver to create the file when it isn't there (New… sets this). */
export const createsFile = (options: Readonly<Record<string, string>>): boolean =>
  CREATE_ON.has((options['create'] ?? '').trim().toLowerCase());

/**
 * Hunt 5, design call 9: the `file` of a draft whose files were checked (requireConnectionFiles) when the draft asks
 * its driver to create it and nothing is there yet, or null. A test never opens such a file, which would make it, so
 * Cancel leaves nothing behind; Save makes it (connections.save).
 */
export async function fileToCreate(
  files: Pick<ConnectionConfig, 'file' | 'options'>,
  driver: Pick<DriverInfo, 'fields'>,
): Promise<string | null> {
  const { file } = files;
  if (!usesFile(driver) || !createsFile(files.options) || file === null || NOT_FILES.has(file)) return null;
  try {
    await stat(file);
    return null;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? file : null;
  }
}

/**
 * The checked real path of a SQLite connection's database file, for backup and restore, which use nothing else of
 * the connection. INVALID_INPUT before any I/O when it has none: `:memory:` and '' name no file there, and a restore
 * would write and delete beside the core's working folder.
 */
export async function requireDatabaseFile(
  config: Pick<ConnectionConfig, 'name' | 'file'>,
  grants: SavedPathGrants,
): Promise<string> {
  if (config.file === null || NOT_FILES.has(config.file))
    throw suiteError('INVALID_INPUT', `${config.name} has no database file`);
  return grants.require('database', config.file);
}

/**
 * `hops` with the key file of each hop whose sign-in reads one replaced by its checked real path, and every other one
 * dropped. @suite/ssh expands ssh_config tokens (`%d`, `%h`, …) in a key path, so a `%` in the real path is written
 * `%%`, which it reads as `%`: it opens exactly the checked file (a picked `id_50%h` too).
 * The keys ~/.ssh/config's IdentityFile entries and the default keys name stay @suite/ssh's own lookup, as with the
 * ssh command. Servers' hops are checked with it too.
 */
export async function requireHopKeys(hops: readonly SshHop[], grants: SavedPathGrants): Promise<SshHop[]> {
  const checked: SshHop[] = [];
  for (const hop of hops) {
    const keyFile =
      hop.keyFile !== null && READS_KEY.has(hop.auth)
        ? (await grants.require('key', hop.keyFile)).replaceAll('%', '%%')
        : null;
    checked.push({ ...hop, keyFile });
  }
  return checked;
}

/** ROB-121: no `data.reason` of its own, so no contract change. */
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
 * ROB-121: the driver speaks its protocol to a socket, as to host:port, so a socket needs no grant; but it must be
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
