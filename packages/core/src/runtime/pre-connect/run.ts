import type { ChildProcess } from 'node:child_process';
import path from 'node:path';
import type { Readable } from 'node:stream';

import { SECRET_NAME_PATTERN, suiteError, type SuiteErrorException } from '@suite/contracts';

import { killProcessTree, spawnInGroup } from '#core/jobs/process-tree';
import { redact } from '#core/server/logger';
import { childEnvironment } from '#core/util/child-env';
import { invocationEnvironment, type Invocation } from './command';
import { maskSecrets } from './mask';
import { outputSecrets } from './output';

// Database 1.x §7.1 "Failures", §7.4 rows 6 and 9: running a resolved pre-connect command. No shell, stdin closed, a
// timeout, cancel, and both outputs capped; the process tree is killed whenever the run ends early. Its stdout is a
// credential: it leaves only as the result, never in an error (the detail is stderr, scrubbed and redacted).

export type Spawn = typeof spawnInGroup;

/** The most stdout read (more fails the run), and the stderr tail kept for the detail. */
export const OUTPUT_CAP = 64 * 1024;
/** How long the pipes may stay open after the program exits (a background child holding them). */
export const PIPE_GRACE_MS = 500;
/** The end of stderr given as the error's detail, in characters. */
const DETAIL_LENGTH = 2048;
/** Shorter values of secret-named variables aren't credentials, and masking them would blank much of the detail. */
const SECRET_VALUE_MIN_LENGTH = 4;

export interface RunResult {
  stdout: string;
  exitCode: number;
  durationMs: number;
}

export interface RunDeps {
  /** Default `spawnInGroup`, so the tree can be killed. */
  spawn?: Spawn;
  signal: AbortSignal;
  /** Scrubbed from the detail too, besides the output's lines and the variables' values (the user name…). */
  scrubValues: readonly string[];
  /** Default `killProcessTree`. */
  kill?: (child: ChildProcess) => void;
  /** The environment the child inherits (see `invocationChildEnvironment`); default `process.env`. */
  baseEnv?: NodeJS.ProcessEnv;
  /** The most stdout read, and the stderr tail kept, in bytes (WP 5.19's pickers read more); default OUTPUT_CAP. */
  outputCap?: number;
  /** The errors' `data.phase` (WP 5.19: a cloud tool's `tunnel` or `token`); default `preConnect`. */
  phase?: RunPhase;
}

/** Which step a run belongs to: the pre-connect command, or a cloud tool's tunnel or sign-in (WP 5.19). */
export type RunPhase = 'preConnect' | 'tunnel' | 'token';

/**
 * The child's environment, lowest to highest: the inherited one without its secrets, `PATH` = the invocation's, then
 * `invocationEnvironment` (what the approval covers). On Windows each layer replaces names that differ only in case.
 */
export function invocationChildEnvironment(
  invocation: Invocation,
  base: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const withPath = childEnvironment({ PATH: invocation.pathEnv }, base, platform);
  return childEnvironment(invocationEnvironment(invocation, platform), withPath, platform);
}

/** The values of the child's variables whose names look secret (an inherited `VAULT_TOKEN`…), which a tool may echo. */
const secretValues = (env: NodeJS.ProcessEnv): string[] =>
  Object.entries(env).flatMap(([name, value]) =>
    value !== undefined && value.length >= SECRET_VALUE_MIN_LENGTH && SECRET_NAME_PATTERN.test(name)
      ? [value]
      : [],
  );

type Failure = (
  code: 'TOOL_NOT_FOUND' | 'TOOL_FAILED' | 'TIMEOUT' | 'CANCELLED',
  message: string,
  extras?: { hint?: string; detail?: string; data?: Record<string, unknown> },
) => SuiteErrorException;

const failureIn =
  (phase: RunPhase): Failure =>
  (code, message, extras = {}) =>
    suiteError(code, message, { ...extras, data: { phase, ...extras.data } });

const cancelled = (failure: Failure, phase: RunPhase, name: string) =>
  failure(
    'CANCELLED',
    phase === 'preConnect' ? 'The pre-connect command was cancelled' : `${name} was cancelled`,
  );

/** A cap for messages: "64 kB", or bytes when it isn't whole kilobytes. */
const capText = (bytes: number): string => (bytes % 1024 === 0 ? `${bytes / 1024} kB` : `${bytes} bytes`);

/** A spawn failure, by its errno code only: Node's message and error carry the arguments. */
function spawnFailure(failure: Failure, name: string, code: string | undefined): SuiteErrorException {
  if (code === 'ENOENT' || code === 'EACCES')
    return failure('TOOL_NOT_FOUND', `${name} could not be started`, {
      hint: "Check that the program exists and can be run, and that the command's folder exists.",
    });
  const errno = code && /^E[A-Z0-9]+$/.test(code) ? ` (${code})` : '';
  return failure('TOOL_FAILED', `${name} could not be started${errno}`);
}

/**
 * The end of what the program wrote to stderr, safe to show (§7.4 row 9): every secret masked, then `redact()`, then
 * the last 2,048 characters. A tail cut to 64 kB can start inside a secret, where no whole match is left to find, so
 * there it also loses a character the cut split and masks as many characters as the longest secret could leave. The
 * same goes for the end when the grace period closed the pipes, which a background child may have been writing to.
 */
function errorDetail(
  stderr: Buffer,
  cut: { start: boolean; end: boolean },
  secrets: readonly string[],
): string {
  let text = new TextDecoder().decode(stderr);
  const partial = secrets.reduce((max, secret) => Math.max(max, secret.length), 0) - 1;
  if (cut.start) text = text.replace(/^\uFFFD+/, '');
  if (cut.end) text = text.replace(/\uFFFD+$/, '');
  // Redacted before it's cut, so a URL's credentials are still recognised as such.
  const masked = maskSecrets(text, secrets, cut.start ? partial : 0, cut.end ? partial : 0);
  return (redact(masked) as string).slice(-DETAIL_LENGTH);
}

/**
 * Runs `invocation` with `spawnInGroup(program, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'], cwd, env })`.
 * Resolves on exit 0 with stdout (UTF-8). Rejects, each with `data.phase` (`deps.phase`, default `preConnect`): TIMEOUT
 * after `timeoutMs`, CANCELLED when `signal` aborts (nothing is spawned if it already has), TOOL_FAILED for stdout over
 * `deps.outputCap` (default 64 kB) or a non-zero exit (detail: the end of stderr, scrubbed of the output, the scrub values, the variables' values
 * and the values of the child's secret-named variables), TOOL_NOT_FOUND when the program can't be started.
 * Pipes still open 500 ms after the exit are closed (the tree killed) and what was read is used.
 */
export function runInvocation(invocation: Invocation, deps: RunDeps): Promise<RunResult> {
  const { signal } = deps;
  const phase = deps.phase ?? 'preConnect';
  const cap = deps.outputCap ?? OUTPUT_CAP;
  const failure = failureIn(phase);
  const name = path.basename(invocation.program);
  if (signal.aborted) return Promise.reject(cancelled(failure, phase, name));
  const kill = deps.kill ?? killProcessTree;
  const started = performance.now();

  const env = invocationChildEnvironment(invocation, deps.baseEnv);
  let child: ChildProcess;
  try {
    child = (deps.spawn ?? spawnInGroup)(invocation.program, invocation.args, {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: invocation.cwd,
      env,
    });
  } catch {
    // A synchronous throw (an invalid argument, an unexpected errno): its message can quote the arguments.
    return Promise.reject(spawnFailure(failure, name, undefined));
  }

  return new Promise<RunResult>((resolve, reject) => {
    const stdout: Buffer[] = [];
    let stdoutBytes = 0;
    let stderr = Buffer.alloc(0);
    let stderrCut = false;
    /** The grace period closed the pipes: what a background child was writing may end mid-secret. */
    let pipesClosed = false;
    let exit: { code: number | null; signal: NodeJS.Signals | null } | null = null;
    let openPipes = 0;
    let settled = false;
    let killed = false;
    let grace: NodeJS.Timeout | undefined;

    const killTree = (): void => {
      if (killed) return;
      killed = true;
      kill(child);
    };
    const settle = (): boolean => {
      if (settled) return false;
      settled = true;
      clearTimeout(timeout);
      clearTimeout(grace);
      signal.removeEventListener('abort', onAbort);
      // Nothing more is read (an early end, or a background child still holding the pipes).
      child.stdout?.destroy();
      child.stderr?.destroy();
      return true;
    };
    const fail = (error: SuiteErrorException): void => {
      if (settled) return;
      killTree(); // a no-op if nothing started: killProcessTree needs a pid
      settle();
      reject(error);
    };
    const stdoutText = (): string => new TextDecoder().decode(Buffer.concat(stdout));

    const finish = (): void => {
      if (!exit || !settle()) return;
      const { code, signal: exitSignal } = exit;
      if (code === 0) {
        resolve({ stdout: stdoutText(), exitCode: 0, durationMs: Math.round(performance.now() - started) });
        return;
      }
      const secrets = [
        ...outputSecrets(stdoutText()),
        ...deps.scrubValues,
        ...Object.values(invocation.env),
        ...secretValues(env),
      ];
      const detail = errorDetail(stderr, { start: stderrCut, end: pipesClosed }, [...new Set(secrets)]);
      const data = exitSignal === null ? { exitCode: code } : { exitCode: code, signal: exitSignal };
      reject(
        failure(
          'TOOL_FAILED',
          `${name} failed (${exitSignal === null ? `exit code ${code}` : `signal ${exitSignal}`})`,
          detail ? { detail, data } : { data },
        ),
      );
    };

    const onAbort = (): void => fail(cancelled(failure, phase, name));
    signal.addEventListener('abort', onAbort, { once: true });
    const timeout = setTimeout(
      () =>
        fail(
          failure(
            'TIMEOUT',
            `${name} didn't finish within ${invocation.timeoutMs / 1000} s`,
            phase === 'preConnect'
              ? { hint: "Raise the pre-connect command's timeout, or check that it doesn't wait for input." }
              : {},
          ),
        ),
      invocation.timeoutMs,
    );

    const watch = (stream: Readable | null, onData: (chunk: Buffer) => void): void => {
      if (!stream) return;
      openPipes++;
      stream.on('data', (chunk: Buffer) => {
        if (!settled) onData(chunk);
      });
      // A read error ends the pipe like a close; it's reported by the exit code, if at all.
      stream.on('error', () => undefined);
      stream.once('close', () => {
        openPipes--;
        if (openPipes === 0) finish();
      });
    };
    watch(child.stdout, (chunk) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > cap)
        fail(
          failure('TOOL_FAILED', `${name} printed more than ${capText(cap)}`, {
            data: { reason: 'outputCap' },
          }),
        );
      else stdout.push(chunk);
    });
    watch(child.stderr, (chunk) => {
      stderr = Buffer.concat([stderr, chunk]);
      if (stderr.length > cap) {
        stderr = stderr.subarray(stderr.length - cap);
        stderrCut = true;
      }
    });

    // Only a spawn failure: the tree is killed with process.kill, never child.kill, and there's no IPC.
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (!exit) fail(spawnFailure(failure, name, error.code));
    });
    child.once('exit', (code: number | null, exitSignal: NodeJS.Signals | null) => {
      if (settled) return; // killed after a timeout, a cancel or too much output
      exit = { code, signal: exitSignal };
      // The program is done: no timeout now, only the grace period for its pipes.
      clearTimeout(timeout);
      if (openPipes === 0) finish();
      else
        grace = setTimeout(() => {
          pipesClosed = true;
          killTree();
          finish();
        }, PIPE_GRACE_MS);
    });
  });
}
