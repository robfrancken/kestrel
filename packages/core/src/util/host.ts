import {
  execFile as nodeExecFile,
  execFileSync,
  spawn as nodeSpawn,
  type ChildProcess,
  type ExecFileException,
  type ExecFileOptions,
  type SpawnOptions,
  type StdioOptions,
} from 'node:child_process';
import { statSync } from 'node:fs';
import path from 'node:path';
import type { Writable } from 'node:stream';

import { childEnvironment, INHERITED_SECRETS } from './child-env';

// The one way the core starts a program (WP 5.21, principle 5). Natively it is node's own spawn and execFile. Inside a
// Flatpak sandbox the programs a user means (pg_dump, git, php, docker, their editor) live on the host, so each one runs
// there through `flatpak-spawn --host`: the same programs with the same arguments as on any other Linux install, never
// a different set. Its environment changes go through a pipe (`--env-fd`), never argv, so a password never shows in a
// process list; inherited secrets are removed on the host as childEnvironment removes them here. The program comes
// after flatpak-spawn's own options, and flatpak-spawn reads options only up to the first argument that doesn't start
// with `-`, so a program name may never start with one, and no argument is ever read as an option.

export type Sandbox = 'none' | 'flatpak';

/** flatpak-spawn inside the sandbox, by its full path: PATH is the host's in a Flatpak (adoptHostPath). */
export const FLATPAK_SPAWN = '/usr/bin/flatpak-spawn';

/** Folders of the host's OS the sandbox sees under /run/host (`--filesystem=host-os:ro`). */
const HOST_OS_DIRS = ['/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64'];

/** The PATH a Linux host has when it says nothing else. */
export const LINUX_DEFAULT_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';

const isFile = (file: string): boolean => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

/** A Flatpak app id (`org.example.App`), from FLATPAK_ID; null outside a Flatpak or when it isn't one. */
export function flatpakAppId(env: NodeJS.ProcessEnv): string | null {
  const id = env['FLATPAK_ID'];
  return id !== undefined && /^[A-Za-z_][\w-]*(\.[A-Za-z_][\w-]*){2,}$/.test(id) && id.length <= 255
    ? id
    : null;
}

/** A Flatpak sets FLATPAK_ID and mounts /.flatpak-info; both are needed, so a variable alone never changes a thing. */
export function detectSandbox(
  env: NodeJS.ProcessEnv,
  fileExists: (file: string) => boolean,
  platform: NodeJS.Platform,
): Sandbox {
  return platform === 'linux' && flatpakAppId(env) !== null && fileExists('/.flatpak-info')
    ? 'flatpak'
    : 'none';
}

let current: Sandbox | undefined;

/** This core's sandbox, detected once. */
export function currentSandbox(): Sandbox {
  return (current ??= detectSandbox(process.env, isFile, process.platform));
}

/** Where the sandbox sees `file` of the host: the host OS's folders under /run/host, anything else (home) as is. */
export function sandboxView(file: string, sandbox: Sandbox): string {
  if (sandbox === 'none' || !path.posix.isAbsolute(file)) return file;
  const normal = path.posix.normalize(file);
  return HOST_OS_DIRS.some((dir) => normal === dir || normal.startsWith(`${dir}/`))
    ? `/run/host${normal}`
    : file;
}

/**
 * The signal that cancels a program: SIGTERM to its process group natively. In a Flatpak the group holds only
 * flatpak-spawn, which passes SIGINT on to the host program's whole process group but SIGTERM only to the program.
 */
export function cancelSignal(sandbox: Sandbox): NodeJS.Signals {
  return sandbox === 'flatpak' ? 'SIGINT' : 'SIGTERM';
}

/**
 * The core's temp folder: `<tmpdir>/suite-<pid>`; in a Flatpak `$XDG_RUNTIME_DIR/app/<id>/suite-<pid>`, the user-only
 * tmpfs the host sees at the same path, so a host program can read a file the core writes for it (a MySQL option file)
 * and nothing reaches the disk. A sandbox's own /tmp is private to it.
 */
export function coreTempDir(options: {
  sandbox: Sandbox;
  env: NodeJS.ProcessEnv;
  tmpdir: string;
  pid: number;
}): string {
  const runtime = options.env['XDG_RUNTIME_DIR'];
  const id = flatpakAppId(options.env);
  const shared =
    options.sandbox === 'flatpak' && id !== null && runtime !== undefined && path.posix.isAbsolute(runtime)
      ? path.posix.join(runtime, 'app', id)
      : options.tmpdir;
  return path.join(shared, `suite-${options.pid}`);
}

/** The host's PATH from `printenv PATH` output: its absolute folders, each once; the Linux default without one. */
export function hostPathFrom(output: string | null): string {
  const dirs = (output ?? '')
    .trim()
    .split(':')
    .filter((dir) => path.posix.isAbsolute(dir) && !dir.includes('\n'));
  return dirs.length > 0 ? [...new Set(dirs)].join(':') : LINUX_DEFAULT_PATH;
}

/**
 * In a Flatpak, makes the host's PATH this core's own, so every program search (which.ts) and every child's PATH is
 * the host's, as on any other install; asked once at start. Does nothing outside a Flatpak.
 */
export function adoptHostPath(sandbox: Sandbox = currentSandbox()): void {
  if (sandbox !== 'flatpak') return;
  let output: string | null = null;
  try {
    output = execFileSync(FLATPAK_SPAWN, ['--host', 'printenv', 'PATH'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: childEnvironment({}),
    });
  } catch {
    // No host PATH: the Linux default below.
  }
  process.env['PATH'] = hostPathFrom(output);
}

export interface HostCommand {
  command: string;
  args: string[];
  /** `NAME=value\0…` for flatpak-spawn's --env-fd; null when the program needs no variable set. */
  envPayload: string | null;
}

const VALID_NAME = /^[^=\0]+$/;

/**
 * How to start `command` on the host from a Flatpak: `flatpak-spawn --host --watch-bus [--directory=<cwd>]
 * [--env-fd=<envFd>] --unset-env=<name>… <command> <args>…`. The variables `env` sets or changes against `base` (the
 * core's own) go in the payload; those it drops, and the inherited secrets it doesn't set, are unset on the host.
 * `--watch-bus` ends the host program when the core goes. Throws for a command that would read as an option.
 */
export function hostCommand(
  command: string,
  args: readonly string[],
  options: { cwd?: string | URL | undefined; env?: NodeJS.ProcessEnv | undefined },
  envFd: number,
  base: NodeJS.ProcessEnv = process.env,
): HostCommand {
  if (command === '' || command.startsWith('-') || command.includes('\0'))
    throw new Error('Not a program the host can run');
  const set: string[] = [];
  const unset = new Set<string>();
  if (options.env !== undefined) {
    for (const [name, value] of Object.entries(options.env)) {
      if (value === undefined || base[name] === value) continue;
      if (!VALID_NAME.test(name) || value.includes('\0')) throw new Error('Not a variable the host can take');
      set.push(`${name}=${value}`);
    }
    for (const name of Object.keys(base)) if (options.env[name] === undefined) unset.add(name);
  }
  for (const name of INHERITED_SECRETS) if (options.env?.[name] === undefined) unset.add(name);
  const cwd = options.cwd === undefined ? undefined : String(options.cwd);
  if (cwd?.includes('\0')) throw new Error('Not a folder the host can use');
  return {
    command: FLATPAK_SPAWN,
    args: [
      '--host',
      '--watch-bus',
      ...(cwd === undefined ? [] : [`--directory=${cwd}`]),
      ...(set.length > 0 ? [`--env-fd=${envFd}`] : []),
      ...[...unset].filter((name) => VALID_NAME.test(name)).map((name) => `--unset-env=${name}`),
      command,
      ...args,
    ],
    envPayload: set.length > 0 ? `${set.join('\0')}\0` : null,
  };
}

/** `stdio` as node reads it: a string stands for all three, a missing entry is a pipe. */
function stdioList(stdio: StdioOptions | undefined): unknown[] {
  if (typeof stdio === 'string') return [stdio, stdio, stdio];
  const list: unknown[] = [...(stdio ?? [])];
  while (list.length < 3) list.push(undefined);
  return list;
}

function sendPayload(pipe: Writable | null | undefined, payload: string): void {
  pipe?.on('error', () => undefined);
  pipe?.end(payload);
}

export interface HostProcesses {
  spawn: (command: string, args: readonly string[], options?: SpawnOptions) => ChildProcess;
  execFile: (
    file: string,
    args: readonly string[],
    options: ExecFileOptions,
    callback: (error: ExecFileException | null, stdout: string, stderr: string) => void,
  ) => ChildProcess;
}

/** spawn and execFile for `sandbox`, over node's (injected for tests). */
export function createHostProcesses(deps: {
  sandbox: () => Sandbox;
  spawn: typeof nodeSpawn;
  execFile: typeof nodeExecFile;
  base?: () => NodeJS.ProcessEnv;
}): HostProcesses {
  const base = deps.base ?? (() => process.env);
  // flatpak-spawn itself needs the sandbox's session bus, and passes on none of its own variables.
  const spawnerEnv = () => childEnvironment({}, base());
  return {
    spawn: (command, args, options = {}) => {
      if (deps.sandbox() === 'none') return deps.spawn(command, args, options);
      if (options.shell) throw new Error('A host program never runs through a shell');
      const stdio = stdioList(options.stdio);
      const host = hostCommand(command, args, options, stdio.length, base());
      const child = deps.spawn(host.command, host.args, {
        ...options,
        env: spawnerEnv(),
        ...(host.envPayload === null ? {} : { stdio: [...stdio, 'pipe'] as StdioOptions }),
      });
      if (host.envPayload !== null)
        sendPayload(child.stdio[stdio.length] as Writable | undefined, host.envPayload);
      return child;
    },
    execFile: (file, args, options, callback) => {
      const done = (error: ExecFileException | null, stdout: string | Buffer, stderr: string | Buffer) =>
        callback(error, String(stdout), String(stderr));
      if (deps.sandbox() === 'none') return deps.execFile(file, args, options, done);
      if (options.shell) throw new Error('A host program never runs through a shell');
      // execFile has no extra pipes: the variables come on stdin, which flatpak-spawn reads to the end before it starts
      // the program, so the program finds its input closed, as a probe expects.
      const host = hostCommand(file, args, options, 0, base());
      const child = deps.execFile(host.command, host.args, { ...options, env: spawnerEnv() }, done);
      sendPayload(child.stdin, host.envPayload ?? '');
      return child;
    },
  };
}

const processes = createHostProcesses({ sandbox: currentSandbox, spawn: nodeSpawn, execFile: nodeExecFile });

/** node's spawn, run on the host from a Flatpak; typed as node's, whose stdio decides which streams exist. */
export const spawn = processes.spawn as typeof nodeSpawn;
/** node's execFile with string output, run on the host from a Flatpak. */
export const execFile = processes.execFile;
