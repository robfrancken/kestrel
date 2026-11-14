import { homedir } from 'node:os';
import path from 'node:path';

import type { ContainerRuntimeState, ContainerTool } from '@suite/contracts';

import { childEnv, withRuntimePath } from '#core/runtimes';
import { execFile } from '#core/util/host';
import { realFileSystem, which, type ToolFileSystem } from '#core/util/which';

// The user's own container runtime (local sites design §8, plan §3.4), for `code`'s docker target and a site's
// services: docker or podman, found on PATH or where their installers put it, never installed by {brand}. A runtime
// that isn't there, whose engine doesn't answer or that has no Compose is a state with a message, never an error.
// Commands run as argv (execFile), never through a shell.

export interface CommandResult {
  code: number | null;
  stdout: string;
}

export interface CommandOutput extends CommandResult {
  stderr: string;
}

export interface CommandOptions {
  cwd?: string;
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
  /** Bytes of output kept per stream; default 1 MiB. */
  maxBuffer?: number;
}

export type RunCommand = (
  file: string,
  args: readonly string[],
  options: CommandOptions,
) => Promise<CommandOutput>;

/** Runs a command with argv only (no shell); never rejects. */
export function runCommand(
  file: string,
  args: readonly string[],
  options: CommandOptions,
): Promise<CommandOutput> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      {
        cwd: options.cwd,
        env: options.env,
        timeout: options.timeoutMs,
        windowsHide: true,
        maxBuffer: options.maxBuffer ?? 1024 * 1024,
      },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : null) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

export interface ContainerSearch {
  pathEnv: string | undefined;
  platform: NodeJS.Platform;
  fs: ToolFileSystem;
  home: string;
  /** Windows: %ProgramFiles%. */
  programFiles?: string;
}

const realSearch = (): ContainerSearch => ({
  pathEnv: process.env['PATH'],
  platform: process.platform,
  fs: realFileSystem,
  home: homedir(),
  programFiles: process.env['ProgramFiles'],
});

/** Where Docker Desktop, Homebrew, OrbStack, Rancher Desktop and Podman's installers put the tools: a GUI app's PATH misses them. */
function installFolders(search: ContainerSearch): string[] {
  if (search.platform === 'win32') {
    const programFiles = search.programFiles ?? 'C:\\Program Files';
    return [
      path.win32.join(programFiles, 'Docker', 'Docker', 'resources', 'bin'),
      path.win32.join(programFiles, 'RedHat', 'Podman'),
    ];
  }
  return [
    '/usr/local/bin',
    '/opt/homebrew/bin',
    path.posix.join(search.home, '.orbstack', 'bin'),
    path.posix.join(search.home, '.rd', 'bin'),
  ];
}

/** The tool's path: PATH first, then the install folders; null when it is nowhere. */
export function containerBinary(tool: ContainerTool, search: ContainerSearch = realSearch()): string | null {
  return which(tool, {
    pathEnv: search.pathEnv,
    platform: search.platform,
    fs: search.fs,
    extraDirs: installFolders(search),
  });
}

export const dockerBinary = (): string | null => containerBinary('docker');

/** A container tool's environment: the core's, with the tool's own folder (its credential helpers) first on PATH. */
export const containerEnv = (
  binary: string,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv => withRuntimePath(childEnv(), [binary], platform);

export type ContainerSetting = 'auto' | ContainerTool;

export interface ContainerRuntime extends ContainerRuntimeState {
  binary: string | null;
}

/** `info --format` fields that only a running engine answers. */
const ENGINE_VERSION: Readonly<Record<ContainerTool, string>> = {
  docker: '{{.ServerVersion}}',
  podman: '{{.Version.Version}}',
};

/** Whether the tool's engine answers (`info`, 10 s): an image runs without Compose (2.73.0, image sites). */
export async function engineAnswers(tool: ContainerTool, binary: string, run: RunCommand): Promise<boolean> {
  const engine = await run(binary, ['info', '--format', ENGINE_VERSION[tool]], {
    timeoutMs: 10_000,
    env: containerEnv(binary),
  });
  return engine.code === 0;
}

/**
 * The runtime the setting names (`auto`: docker, then podman, the first found), with Compose's version
 * (`compose version --short`, 5 s; failing is `noCompose`) and whether its engine answers (`info`, 10 s; failing is
 * `daemonDown`).
 */
export async function containerTool(
  setting: ContainerSetting,
  locate: (tool: ContainerTool) => string | null,
  run: RunCommand,
): Promise<ContainerRuntime> {
  for (const tool of setting === 'auto' ? (['docker', 'podman'] as const) : [setting]) {
    const binary = locate(tool);
    if (binary === null) continue;
    const env = containerEnv(binary);
    const compose = await run(binary, ['compose', 'version', '--short'], { timeoutMs: 5000, env });
    if (compose.code !== 0) return { tool, state: 'noCompose', version: null, binary };
    const version = composeVersion(compose.stdout);
    const ready = await engineAnswers(tool, binary, run);
    return { tool, state: ready ? 'ready' : 'daemonDown', version, binary };
  }
  return { tool: null, state: 'notInstalled', version: null, binary: null };
}

/** `compose version --short`'s first line, without a leading `v`. */
function composeVersion(stdout: string): string | null {
  const line = stdout.split(/\r?\n/)[0]?.trim().replace(/^v/, '') ?? '';
  return line === '' ? null : line.slice(0, 64);
}

/** Compose 2.24.4 added the `!override` tag the loopback override file needs. */
export function supportsOverride(version: string | null): boolean {
  const parts = /^v?(\d+)\.(\d+)\.(\d+)/
    .exec(version ?? '')
    ?.slice(1)
    .map(Number);
  if (!parts) return false;
  const [major, minor, patch] = parts as [number, number, number];
  return major !== 2 ? major > 2 : minor !== 24 ? minor > 24 : patch >= 4;
}
