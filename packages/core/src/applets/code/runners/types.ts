import type { CodeStatusCode } from '@suite/contracts';

import type { OriginPort } from '#core/services';

// Run-code design §3.3 and CM1: a runner starts an interpreter on a target with the script coming on stdin. Runners
// are language-neutral: they know nothing of PHP beyond the interpreter name and arguments the run manager gives.

export type ResolvedTarget =
  /**
   * `env`: a site's (local sites design §6.3), its PHP first on PATH; the core's child environment without one. `lerd`
   * (B9): the binary is Lerd's wrapper, which runs PHP in its container in the same folder; `shared` is whether `cwd`
   * is inside the home folder, which Lerd always shares with its container.
   */
  | {
      kind: 'local';
      binary: string;
      cwd: string;
      env?: Record<string, string>;
      lerd?: { shared: boolean };
    }
  | { kind: 'server'; serverId: string; path: string }
  | { kind: 'docker'; projectPath: string; composeFile: string | null; service: string; path: string };

export interface RunnerProcess {
  stdin: NodeJS.WritableStream;
  stdout: NodeJS.ReadableStream;
  stderr: NodeJS.ReadableStream;
  exited: Promise<{ code: number | null; signal: string | null }>;
  /** The local process (group leader) id, when there is one on this machine. */
  readonly pid?: number;
  /** Idempotent; resolves when the target-side process is gone or after 5 s. */
  kill(): Promise<void>;
}

/** The target can't start the interpreter: the run finishes 'failed' with this status. */
export class RunnerStartError extends Error {
  constructor(
    readonly status: CodeStatusCode,
    readonly detail?: string,
  ) {
    super(detail === undefined ? status : `${status}: ${detail}`);
    this.name = 'RunnerStartError';
  }
}

export interface RunContext {
  /** The interpreter on a remote target or in a container ('php'); a local target names its binary itself. */
  interpreter: string;
  interpreterArgs: readonly string[];
  /** Hex; names the docker pid file. Never the run's marker. */
  pidToken: string;
  timeoutSeconds: number;
  origin: OriginPort;
  signal: AbortSignal;
}

export interface Runner<T extends ResolvedTarget = ResolvedTarget> {
  readonly kind: T['kind'];
  start(target: T, ctx: RunContext): Promise<RunnerProcess>;
}

/** How long kill() waits for the target-side process before it gives up. */
export const KILL_WAIT_MS = 5000;

/** `promise`, or undefined once `ms` have passed. */
export function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    timer.unref?.();
    void promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}

/** Single-quotes `text` for a POSIX shell. */
export function shellQuote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/** Runs `fn` once; later calls get the first call's promise. */
export function once(fn: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null;
  return () => (running ??= fn());
}
