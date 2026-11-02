import type { Socket } from 'node:net';

import { suiteError, type TunnelConfig } from '@suite/contracts';
import { listenLoopback } from '@suite/egress';

import type { HostRule } from '#core/egress/owners';
import type { Invocation } from '#core/runtime/pre-connect/command';
import { runInvocation, type RunDeps, type RunResult } from '#core/runtime/pre-connect/run';
import { awsEnvironment, toolCwd } from './env';
import type { CloudPhase } from './errors';
import type { TunnelSpec } from './supervisor';
import { olderVersion, PLUGIN_ENV_VERSION, type CloudToolLaunch } from './tools';
import { filterAwsProfiles, REGION } from './validate';

// AWS Systems Manager port forwarding (WP 5.19 §3.2) through the user's own AWS CLI and Session Manager plugin:
// `aws ssm start-session` with the AWS-StartPortForwardingSessionToRemoteHost document. Every user value is one
// `--name=value` argument, so none can read as an option; a typed secret key goes only into aws's environment, never
// into argv. The plugin `aws` runs by name is the one the core resolved, first on PATH.

export type SsmTunnelConfig = Extract<TunnelConfig, { kind: 'awsSsm' }>;

export interface SsmContext {
  launch: { aws: CloudToolLaunch; plugin: CloudToolLaunch };
  /** The typed secret access key (`cloudSecret`) for `config.accessKeyId`, or null for the profile and its chain. */
  secret: string | null;
  /** The region to pass: the connection's, else `awsRegion()`'s; null leaves it to the CLI. */
  region: string | null;
  connectionId: string;
  /** The connection's gated socket factory, for the probe of the plugin's `localhost` listener. */
  socket: () => Socket;
  /** The core's environment; default `process.env`. */
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
}

const DOCUMENT = 'AWS-StartPortForwardingSessionToRemoteHost';
const READY = /^Port (\d+) opened for sessionId (\S+?)\.?$/;
const PROBE_MS = 2_000;
const ONE_SHOT_MS = 15_000;
/** The most a one-shot call reads (Q11): a long profile list is more than pre-connect's default. */
const ONE_SHOT_OUTPUT_CAP = 4 * 1024 * 1024;

/** A port no one is listening on now, for the plugin's `localPortNumber`: bound on 127.0.0.1, read, released. */
export async function freeLoopbackPort(): Promise<number> {
  const listener = await listenLoopback(() => undefined, 0);
  const { port } = listener;
  await listener.close();
  return port;
}

/** Whether something accepts on `host:port`, through the gated socket factory (loopback, exempt). */
function accepts(socket: () => Socket, host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = socket();
    const done = (ok: boolean): void => {
      clearTimeout(timer);
      probe.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), PROBE_MS);
    probe.once('connect', () => done(true));
    probe.once('error', () => done(false));
    probe.connect(port, host);
  });
}

/** `aws`'s environment for this connection: typed keys when it has an access key (whose secret ssmTunnelSpec checked). */
function environment(config: Pick<SsmTunnelConfig, 'accessKeyId'>, ctx: SsmContext): NodeJS.ProcessEnv {
  const keys =
    config.accessKeyId !== null && ctx.secret !== null
      ? { accessKeyId: config.accessKeyId, secretAccessKey: ctx.secret }
      : null;
  return awsEnvironment({
    pluginPath: ctx.launch.plugin.program,
    keys,
    ...(ctx.env ? { env: ctx.env } : {}),
    ...(ctx.platform ? { platform: ctx.platform } : {}),
    ...(ctx.home ? { home: ctx.home } : {}),
  });
}

/** The profile argument: none with typed keys, which replace the profile and its chain. */
const profileArgs = (
  config: Pick<SsmTunnelConfig, 'accessKeyId' | 'profile'>,
  secret: string | null,
): string[] =>
  config.profile !== null && !(config.accessKeyId !== null && secret !== null)
    ? [`--profile=${config.profile}`]
    : [];

/**
 * The supervisor's spec for an SSM tunnel (§3.2): a new inner port at each start, ready on the plugin's line for that
 * port only. A typed access key without its secret is SECRET_UNAVAILABLE: falling back to the profile or the default
 * identity would sign in as someone the connection doesn't name (review of #494).
 */
export function ssmTunnelSpec(config: SsmTunnelConfig, ctx: SsmContext): TunnelSpec {
  if (config.accessKeyId !== null && ctx.secret === null)
    throw suiteError(
      'SECRET_UNAVAILABLE',
      'This connection’s AWS access key needs its secret, which isn’t saved',
      {
        hint: 'Enter the secret access key in the connection’s tunnel settings.',
      },
    );
  const platform = ctx.platform ?? process.platform;
  const { aws } = ctx.launch;
  /** The inner port this start asked the plugin for: the ready line must name exactly it. */
  let asked: number | null = null;
  const argsOf = (innerPort: number | null | undefined): string[] => [
    'ssm',
    'start-session',
    `--target=${config.target}`,
    `--document-name=${DOCUMENT}`,
    `--parameters=${JSON.stringify({
      host: [config.remoteHost],
      portNumber: [String(config.remotePort)],
      localPortNumber: [String(innerPort ?? 0)],
    })}`,
    ...profileArgs(config, ctx.secret),
    ...(ctx.region === null ? [] : [`--region=${ctx.region}`]),
  ];
  return {
    connectionId: ctx.connectionId,
    provider: 'awsSsm',
    launch: aws,
    innerPort: freeLoopbackPort,
    argsFor: (innerPort) => {
      asked = innerPort ?? null;
      return argsOf(innerPort);
    },
    env: environment(config, ctx),
    cwd: toolCwd(aws, platform),
    secrets: ctx.secret === null ? [] : [ctx.secret],
    ready: (line) => {
      const match = READY.exec(line.trim());
      return match && asked !== null && asked <= 65_535 && match[1] === String(asked) ? asked : null;
    },
    // The plugin listens on `localhost`: IPv4 first, then IPv6.
    innerHost: async (port) => {
      for (const host of ['127.0.0.1', '::1']) if (await accepts(ctx.socket, host, port)) return host;
      throw new Error(`Nothing accepted on localhost:${port}`);
    },
    label: `AWS SSM through ${config.target} to ${config.remoteHost}:${config.remotePort}`,
    failureContext: { profile: config.profile },
  };
}

/** The hosts the CLI is expected to reach for SSM in `region` (for the ledger; not observed traffic). */
export function ssmHosts(region: string): HostRule[] {
  const domain = region.startsWith('cn-') ? 'amazonaws.com.cn' : 'amazonaws.com';
  return ['ssm', 'ssmmessages'].map((service) => ({
    host: `${service}.${region}.${domain}`,
    port: 443,
    protocol: 'https' as const,
  }));
}

/**
 * Q13: a Session Manager plugin older than 1.2.536.0 gets the StartSession response, session token included, from the
 * CLI in argv, where other local users' `ps` can read it. The warning to show, or null.
 */
export function ssmPluginWarning(version: string | null): string | null {
  if (version === null || !olderVersion(version, PLUGIN_ENV_VERSION)) return null;
  return `This Session Manager plugin (${version}) is older than ${PLUGIN_ENV_VERSION}: the AWS CLI passes it the session's token on its command line, which other users of this computer can read. Update the plugin.`;
}

export interface AwsOneShotDeps {
  signal: AbortSignal;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
  /** Default `runInvocation`. */
  run?: (invocation: Invocation, deps: RunDeps) => Promise<RunResult>;
}

/** Runs `aws <args>` once, with its own environment, and answers its stdout. */
async function awsOnce(
  aws: CloudToolLaunch,
  args: readonly string[],
  deps: AwsOneShotDeps,
  phase: CloudPhase = 'tunnel',
): Promise<string> {
  const platform = deps.platform ?? process.platform;
  const env = awsEnvironment({
    ...(deps.env ? { env: deps.env } : {}),
    platform,
    ...(deps.home ? { home: deps.home } : {}),
  });
  const pathName = Object.keys(env).find(
    (name) => (platform === 'win32' ? name.toUpperCase() : name) === 'PATH',
  );
  const { stdout } = await (deps.run ?? runInvocation)(
    {
      program: aws.program,
      args: [...aws.prefixArgs, ...args],
      env: {},
      dbEnv: {},
      pathEnv: pathName === undefined ? '' : (env[pathName] ?? ''),
      cwd: toolCwd(aws, platform) ?? deps.home ?? process.cwd(),
      output: 'none',
      timeoutMs: ONE_SHOT_MS,
    },
    { signal: deps.signal, scrubValues: [], baseEnv: env, phase, outputCap: ONE_SHOT_OUTPUT_CAP },
  );
  return stdout;
}

/** The profiles `aws configure list-profiles` names, without any that fail the profile rule. */
export async function awsProfiles(aws: CloudToolLaunch, deps: AwsOneShotDeps): Promise<string[]> {
  const stdout = await awsOnce(aws, ['configure', 'list-profiles'], deps);
  return filterAwsProfiles(
    stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== ''),
  );
}

/**
 * The region to use: the connection's, else the profile's (`aws configure get region`), else `AWS_REGION` or
 * `AWS_DEFAULT_REGION`; null when none is set, or none follows the region rule.
 */
export async function awsRegion(
  config: Pick<SsmTunnelConfig, 'region' | 'profile'>,
  aws: CloudToolLaunch,
  deps: AwsOneShotDeps,
): Promise<string | null> {
  const valid = (region: string | undefined | null): string | null =>
    region && REGION.test(region.trim()) ? region.trim() : null;
  if (config.region !== null) return valid(config.region);
  const profile = config.profile === null ? [] : [`--profile=${config.profile}`];
  const configured = await awsOnce(aws, ['configure', 'get', 'region', ...profile], deps).catch(() => null);
  const env = deps.env ?? process.env;
  return valid(configured) ?? valid(env['AWS_REGION']) ?? valid(env['AWS_DEFAULT_REGION']);
}
