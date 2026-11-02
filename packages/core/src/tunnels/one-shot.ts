import type { Invocation } from '#core/runtime/pre-connect/command';
import { runInvocation, type RunDeps, type RunResult } from '#core/runtime/pre-connect/run';
import { awsEnvironment, cloudToolEnvironment, toolCwd } from './env';
import type { CloudPhase } from './errors';
import type { CloudToolLaunch } from './tools';

// One run of a cloud tool that answers on stdout (WP 5.19 §3.1.3, Review of #503 L7): `aws configure …`, `kubectl get
// …`, a tool's `--version`. Each runs with the tool's own environment, no shell, a timeout and a cap on what it prints.

const ONE_SHOT_MS = 15_000;
/** The most a one-shot call reads (Q11): a long profile list or a big cluster is more than pre-connect's default. */
export const ONE_SHOT_OUTPUT_CAP = 4 * 1024 * 1024;

export interface CloudOneShotDeps {
  signal: AbortSignal;
  /** The core's environment, which the tool's own is built from; default `process.env`. */
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
  /** Default `runInvocation`. */
  run?: (invocation: Invocation, deps: RunDeps) => Promise<RunResult>;
}

/**
 * Runs `<tool> <args>` once and answers its stdout; a failure is `runInvocation`'s, in `phase`. `keys`: `aws` signs in
 * with a typed access key, in its environment only, and the secret is scrubbed from anything it prints.
 */
export async function cloudToolOnce(
  launch: CloudToolLaunch,
  args: readonly string[],
  deps: CloudOneShotDeps,
  opts: {
    phase?: CloudPhase;
    timeoutMs?: number;
    keys?: { accessKeyId: string; secretAccessKey: string } | null;
  } = {},
): Promise<string> {
  const platform = deps.platform ?? process.platform;
  const base = {
    ...(deps.env ? { env: deps.env } : {}),
    platform,
    ...(deps.home ? { home: deps.home } : {}),
  };
  const keys = launch.tool === 'aws' ? (opts.keys ?? null) : null;
  const env = keys ? awsEnvironment({ ...base, keys }) : cloudToolEnvironment(launch.tool, base);
  const pathName = Object.keys(env).find(
    (name) => (platform === 'win32' ? name.toUpperCase() : name) === 'PATH',
  );
  const { stdout } = await (deps.run ?? runInvocation)(
    {
      program: launch.program,
      args: [...launch.prefixArgs, ...args],
      env: {},
      dbEnv: {},
      pathEnv: pathName === undefined ? '' : (env[pathName] ?? ''),
      cwd: toolCwd(launch, platform) ?? deps.home ?? process.cwd(),
      output: 'none',
      timeoutMs: opts.timeoutMs ?? ONE_SHOT_MS,
    },
    {
      signal: deps.signal,
      scrubValues: keys ? [keys.secretAccessKey] : [],
      baseEnv: env,
      phase: opts.phase ?? 'tunnel',
      outputCap: ONE_SHOT_OUTPUT_CAP,
    },
  );
  return stdout;
}
