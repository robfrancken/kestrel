import { homedir } from 'node:os';
import path from 'node:path';

import type { CloudTool } from '@suite/contracts';

import { childEnv, withRuntimePath } from '#core/runtimes/env';
import { programPath } from '#core/util/which';
import type { CloudToolLaunch } from './tools';

// WP 5.19 plan §3.2 and §3.3: each cloud tool's environment. It starts from the core's own without its app variables
// and the database secrets (`childEnv`), with PATH's absolute folders and the GUI install folders (`programPath`), so
// what a tool looks up by name (the Session Manager plugin, a kubeconfig's `exec` plugin) is found as in a terminal.
// The user's own credentials stay in the user's own tools: the core adds only what the user typed.

export interface ToolEnvironmentOptions {
  /** The core's environment; default `process.env`. */
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
}

export interface AwsEnvironmentOptions extends ToolEnvironmentOptions {
  /** The Session Manager plugin the core resolved (and approved), first on PATH: `aws` runs it by name. */
  pluginPath?: string | null;
  /** A typed access key and its secret (the connection's `cloudSecret`), instead of the profile and its chain. */
  keys?: { accessKeyId: string; secretAccessKey: string } | null;
}

/** AWS variables that would pick other credentials than a typed key. */
const AWS_PROFILE_VARIABLES = ['AWS_PROFILE', 'AWS_DEFAULT_PROFILE', 'AWS_SESSION_TOKEN'];

/** `env` without `names`; Windows names ignore case. */
function without(
  env: NodeJS.ProcessEnv,
  names: readonly string[],
  platform: NodeJS.Platform,
): NodeJS.ProcessEnv {
  const fold = (name: string) => (platform === 'win32' ? name.toUpperCase() : name);
  const dropped = new Set(names.map(fold));
  return Object.fromEntries(Object.entries(env).filter(([name]) => !dropped.has(fold(name))));
}

/** `childEnv(env)` with PATH set to `programPath(…)`, under the variable's own name (Windows' `Path`). */
function baseEnvironment(opts: ToolEnvironmentOptions): NodeJS.ProcessEnv {
  const platform = opts.platform ?? process.platform;
  const home = opts.home ?? homedir();
  const base = childEnv(opts.env ?? process.env);
  const fold = (name: string) => (platform === 'win32' ? name.toUpperCase() : name);
  const name =
    Object.keys(base).find((key) => fold(key) === 'PATH') ?? (platform === 'win32' ? 'Path' : 'PATH');
  return { ...without(base, ['PATH'], platform), [name]: programPath(base[name], platform, home) };
}

/**
 * `aws`'s environment: the plugin's folder first on PATH, no pager and no auto-prompt (nothing may wait for input), and
 * with typed keys, `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` set and the profile and session token removed. The
 * secret goes only here, never into argv.
 */
export function awsEnvironment(opts: AwsEnvironmentOptions = {}): NodeJS.ProcessEnv {
  const platform = opts.platform ?? process.platform;
  const base = withRuntimePath(baseEnvironment(opts), opts.pluginPath ? [opts.pluginPath] : [], platform);
  const set: Record<string, string> = { AWS_PAGER: '', AWS_CLI_AUTO_PROMPT: 'off' };
  if (opts.keys) {
    set['AWS_ACCESS_KEY_ID'] = opts.keys.accessKeyId;
    set['AWS_SECRET_ACCESS_KEY'] = opts.keys.secretAccessKey;
  }
  const removed = opts.keys ? [...AWS_PROFILE_VARIABLES, ...Object.keys(set)] : Object.keys(set);
  return { ...without(base, removed, platform), ...set };
}

/** `kubectl`'s environment: `KUBECONFIG` and the kubeconfig's `exec` plugins as in a terminal (Q9). */
export const kubectlEnvironment = (opts: ToolEnvironmentOptions = {}): NodeJS.ProcessEnv =>
  baseEnvironment(opts);

/** `az`'s environment: no telemetry, and only errors on stderr (WP 5.19 plan §3.5). */
export const azEnvironment = (opts: ToolEnvironmentOptions = {}): NodeJS.ProcessEnv => ({
  ...without(
    baseEnvironment(opts),
    ['AZURE_CORE_COLLECT_TELEMETRY', 'AZURE_CORE_ONLY_SHOW_ERRORS'],
    opts.platform ?? process.platform,
  ),
  AZURE_CORE_COLLECT_TELEMETRY: 'false',
  AZURE_CORE_ONLY_SHOW_ERRORS: 'true',
});

/** A tool's own environment without anything the connection adds (no plugin, no keys): its `--version`'s. */
export const cloudToolEnvironment = (
  tool: CloudTool,
  opts: ToolEnvironmentOptions = {},
): NodeJS.ProcessEnv =>
  tool === 'aws' ? awsEnvironment(opts) : tool === 'az' ? azEnvironment(opts) : baseEnvironment(opts);

/**
 * The folder a cloud tool runs in: on Windows its own (`aws.exe` finds the plugin by name, and that search includes the
 * current folder), elsewhere undefined, for the caller's own choice.
 */
export function toolCwd(
  launch: Pick<CloudToolLaunch, 'program'>,
  platform: NodeJS.Platform,
): string | undefined {
  return platform === 'win32' ? path.win32.dirname(launch.program) : undefined;
}
