import path from 'node:path';

import type { NativeServiceKind, Settings } from '@suite/contracts';

import { freePortFrom, hiddenPort, PORT_RANGE, type PortProbe } from '../ports';
import { sitesError } from '../view';

// Native services (local sites Phase 3 plan §3.3): one instance per kind and line for the whole user, from a managed
// runtime, every listener on loopback and no password anywhere (Q10). A kind says how its instance is initialised,
// configured, run and stopped, always as {brand}-built argv and generated files, never a shell. Its folder is
// <dataDir>/sites/services/<id>/: data/, run/ (sockets, pid files) and logs/, readable by the user only.

/** What a kind needs to build its commands: the instance, its runtime, its folders and its ports. */
export interface NativeContext {
  id: string;
  kind: NativeServiceKind;
  line: string;
  /** The runtime's version, as the installed folder names it. */
  version: string;
  /** The runtime's main executable: its other programs sit beside it. */
  bin: string;
  dir: string;
  data: string;
  run: string;
  log: string;
  port: number;
  /**
   * The port the web UI listens on (Mailpit's, RustFS's console): since #886's follow-up a hidden one, which the router
   * fronts on the instance's advertised port. `run` binds the UI here.
   */
  uiPort: number | null;
  platform: NodeJS.Platform;
  /** An S3 service's key pair (B8, WP 13.25), for its environment only: no other kind gets one. */
  keys?: { accessKeyId: string; secretAccessKey: string };
}

/** A command: the program, then its arguments. */
export type Argv = readonly string[];

export interface ConfigFile {
  file: string;
  text: string;
}

export interface NativeKind {
  kind: NativeServiceKind;
  /** The ports it takes when they are free: the service's, and its web UI's (Mailpit). */
  standard: { port: number; uiPort: number | null };
  /** The commands that set up an empty data folder, in order; null when it needs none. */
  init(ctx: NativeContext): Argv[] | null;
  /** Files written before every start, so what {brand} wrote always holds (Postgres's pg_hba.conf). */
  config(ctx: NativeContext): ConfigFile[];
  run(ctx: NativeContext): Argv;
  /** The command that stops it; null: SIGTERM to its group. */
  stop(ctx: NativeContext): Argv | null;
  /**
   * The environment its commands get, from {brand}'s child environment: without what it reads to change itself, and
   * with what it must be told there (an S3 service's keys).
   */
  env?(base: NodeJS.ProcessEnv, ctx?: NativeContext): NodeJS.ProcessEnv;
  /** Folders of its own besides data/ and run/, made the user's alone before every start (MySQL's file folder). */
  folders?(ctx: NativeContext): string[];
}

export const nativeRoot = (dataDir: string): string => path.join(dataDir, 'sites', 'services');

export function nativeFolders(
  dataDir: string,
  id: string,
): Pick<NativeContext, 'dir' | 'data' | 'run' | 'log'> {
  const dir = path.join(nativeRoot(dataDir), id);
  return {
    dir,
    data: path.join(dir, 'data'),
    run: path.join(dir, 'run'),
    log: path.join(dir, 'logs', `${id}.log`),
  };
}

const flavourOf = (platform: NodeJS.Platform) => (platform === 'win32' ? path.win32 : path.posix);

/** A path inside one of the instance's folders, in its OS's own style. */
export const inside = (ctx: Pick<NativeContext, 'platform'>, folder: string, name: string): string =>
  flavourOf(ctx.platform).join(folder, name);

/** The runtime's own folder: its main executable sits in its bin/. */
export function runtimeRoot(ctx: Pick<NativeContext, 'bin' | 'platform'>): string {
  const flavour = flavourOf(ctx.platform);
  return flavour.dirname(flavour.dirname(ctx.bin));
}

/** `base` without the keys that start with one of `prefixes` (upper case): what a kind leaves out of its environment. */
export const withoutEnv = (base: NodeJS.ProcessEnv, prefixes: readonly string[]): NodeJS.ProcessEnv =>
  Object.fromEntries(
    Object.entries(base).filter(([key]) => !prefixes.some((prefix) => key.toUpperCase().startsWith(prefix))),
  );

/** INVALID_INPUT `unsafeArgument`: the instance's folder has a character its config file can't hold. */
export const unsafeValue = (ctx: Pick<NativeContext, 'id'>) =>
  sitesError('INVALID_INPUT', `${ctx.id}’s folder has a character its config can’t hold`, 'unsafeArgument');

/** `value` for a generated config file; a control character (a line break) would start a line of its own: refused. */
export function configValue(ctx: Pick<NativeContext, 'id'>, value: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are what it looks for
  if (/[\u0000-\u001f\u007f]/.test(value)) throw unsafeValue(ctx);
  return value;
}

/** Another program of the runtime, beside its main executable: initdb and pg_ctl beside postgres. */
export function sibling(ctx: Pick<NativeContext, 'bin' | 'platform'>, name: string): string {
  const flavour = flavourOf(ctx.platform);
  return flavour.join(flavour.dirname(ctx.bin), ctx.platform === 'win32' ? `${name}.exe` : name);
}

export type PortSettings = Pick<
  Settings,
  'sites.basePort' | 'sites.routerPort' | 'sites.httpsPort' | 'sites.dnsPort'
>;

/**
 * An instance's ports (§3.3): the kind's standard ones when free, else the next free ones, past `taken` (the other
 * instances'), sites.basePort's range, and the router, HTTPS and DNS ports. IO_ERROR `portInUse` when none near is free.
 */
export async function choosePorts(
  kind: NativeKind,
  settings: PortSettings,
  taken: ReadonlySet<number>,
  probe: PortProbe,
): Promise<{ port: number; uiPort: number | null }> {
  const avoid = avoiding(settings, taken);
  const busy = (port: number) =>
    sitesError('IO_ERROR', `No port near ${port} is free for ${kind.kind}`, 'portInUse');
  const port = await freePortFrom(kind.standard.port, avoid, probe);
  if (port === null) throw busy(kind.standard.port);
  if (kind.standard.uiPort === null) return { port, uiPort: null };
  const uiPort = await freePortFrom(kind.standard.uiPort, (other) => other === port || avoid(other), probe);
  if (uiPort === null) throw busy(kind.standard.uiPort);
  return { port, uiPort };
}

/** The ports an instance never takes: `taken` (the other instances'), sites.basePort's range, and sites' own. */
function avoiding(settings: PortSettings, taken: ReadonlySet<number>): (port: number) => boolean {
  const base = settings['sites.basePort'];
  const sitesOwn = new Set([
    settings['sites.routerPort'],
    settings['sites.httpsPort'],
    settings['sites.dnsPort'],
  ]);
  return (port) => taken.has(port) || sitesOwn.has(port) || (port >= base && port < base + PORT_RANGE);
}

/** #886's follow-up: the hidden port a kind's web UI listens on for this start, past the same ports choosePorts avoids. */
export async function chooseUiTarget(
  settings: PortSettings,
  taken: ReadonlySet<number>,
  probe: PortProbe,
): Promise<number> {
  const port = await hiddenPort(avoiding(settings, taken), probe);
  if (port === null) throw sitesError('IO_ERROR', 'No loopback port is free for the web UI', 'portInUse');
  return port;
}
