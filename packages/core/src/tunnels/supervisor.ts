import type { ChildProcess } from 'node:child_process';
import type { Socket } from 'node:net';

import { isSuiteError, suiteError, type SuiteError } from '@suite/contracts';
import { listenLoopback } from '@suite/egress';
import { retryWithBackoff } from '@suite/ssh';

import { processIdentity, type ProcessIdentity } from '#core/jobs/identity';
import { killPidTree, spawnInGroup } from '#core/jobs/process-tree';
import type { TrackedProcesses } from '#core/jobs/tracked';
import type { Logger } from '#core/services';
import { readLines } from '#core/util/lines';
import { redactSecretShapes, redactTexts } from '#core/util/redact';
import { cloudToolFailed, type CloudFailureContext } from './errors';
import type { CloudToolLaunch } from './tools';

// The cloud tunnel supervisor (WP 5.19 §3.4): a cloud tool (`aws ssm start-session`, `kubectl port-forward`) run as a
// child behind a listener the core owns. The core listens on 127.0.0.1 once, so `localPort` never changes; each socket
// is piped to the current child's own listener (its inner port) only after that child's ready line, so a process that
// takes an old inner port during a restart receives nothing (approval change 2). After a drop nothing restarts until
// the next socket, so an idle connection holds no cloud session.

/** What the connection runtime holds while a tunnel is open: an SSH tunnel matches it too. */
export interface RuntimeTunnel {
  localHost: string;
  localPort: number;
  state(): 'ready' | 'reconnecting' | 'closed';
  close(): Promise<void>;
}

export interface CloudTunnel extends RuntimeTunnel {
  label: string;
  /** Signals the current child's process group now, without waiting (the core's close hook). */
  killNow(): void;
}

/** The subset of SshEvent that ConnectionRuntime.onTunnelEvent maps. */
export interface CloudTunnelEvent {
  type: 'reconnecting' | 'reconnected' | 'closed';
  error?: SuiteError;
}

export interface TunnelSpec {
  connectionId: string;
  provider: 'awsSsm' | 'kubernetes' | 'cloudSqlProxy';
  launch: CloudToolLaunch;
  /** The inner port to ask the tool for at each start; null when the tool picks it (kubectl's `:<remotePort>`). */
  innerPort(): Promise<number | null>;
  argsFor(innerPort: number | null): string[];
  env: NodeJS.ProcessEnv;
  cwd: string | undefined;
  /** Values redacted from every line the tool writes (a typed secret key). */
  secrets: readonly string[];
  /** The inner port the child listens on, from its ready line, or null for any other line. */
  ready(line: string): number | null;
  /** Whether a line after ready means the tunnel dropped (kubectl's `lost connection to pod`). */
  dropped?(line: string): boolean;
  /** The loopback address that accepts on the inner port (`127.0.0.1` or `::1`). */
  innerHost(port: number): Promise<string>;
  label: string;
  /** What a failure's hint may name: the connection's profile or namespace (they passed cloudProblems). */
  failureContext?: CloudFailureContext;
}

export interface SupervisorDeps {
  tracked: TrackedProcesses;
  logger: Logger;
  /** The connection's gated socket factory (loopback, exempt): the pipe to the child's inner port. */
  socket: () => Socket;
  /** How long a socket waits for a (re)starting child before it's reset: the connection timeout. */
  waitMs: number;
  onEvent(event: CloudTunnelEvent): void;
  signal: AbortSignal;
  spawn?: typeof spawnInGroup;
  kill?: (pid: number) => void;
  identity?: (pid: number) => Promise<ProcessIdentity | null>;
  random?: () => number;
  readyTimeoutMs?: number;
  platform?: NodeJS.Platform;
  /** Called with the tunnel before its first child starts, so a close or killAll can reach a start in flight. */
  onCreated?(tunnel: CloudTunnel): void;
}

const READY_TIMEOUT_MS = 60_000;
const MAX_LINE = 8 * 1024;
const TAIL_LINES = 40;
const EXIT_WAIT_MS = 2_000;

/** Failures a retry can't fix: the tunnel closes with them. */
const FINAL_REASONS = new Set([
  'denied',
  'signInExpired',
  'noCredentials',
  'targetNotFound',
  'profileMissing',
  'regionMissing',
  'toolMissing',
]);

const reasonOf = (error: unknown): string | undefined =>
  isSuiteError(error) ? ((error.data as { reason?: string } | undefined)?.reason ?? undefined) : undefined;

/** One started child: its process, where it listens, and the sockets piped to it. */
interface Child {
  proc: ChildProcess;
  pid: number;
  host: string;
  port: number;
  exited: Promise<void>;
  killed: boolean;
  piped: Set<Socket>;
}

interface Waiting {
  socket: Socket;
  timer: ReturnType<typeof setTimeout>;
}

/** Thrown inside a restart when no socket waits any more: the retries stop, and the next socket starts again. */
const IDLE = new Error('no socket is waiting');

/**
 * Starts the tunnel: the core's listener, then the first child, resolved once it's ready. Rejects (and leaves nothing
 * running) when the first start fails, with the classified TOOL_FAILED, TOOL_NOT_FOUND or TIMEOUT, or CANCELLED when
 * the tunnel is closed or the signal aborts meanwhile.
 */
export async function startCloudTunnel(spec: TunnelSpec, deps: SupervisorDeps): Promise<CloudTunnel> {
  const spawn = deps.spawn ?? spawnInGroup;
  const kill = deps.kill ?? ((pid: number) => killPidTree(pid));
  const platform = deps.platform ?? process.platform;
  const identity = deps.identity ?? ((pid: number) => processIdentity(pid, platform));
  const readyTimeoutMs = deps.readyTimeoutMs ?? READY_TIMEOUT_MS;
  const owner = `cloudTunnel:${spec.connectionId}`;
  const { tool } = spec.launch;
  const phase = 'tunnel' as const;

  const controller = new AbortController();
  const onAbort = () => void tunnel.close();
  let current: 'starting' | 'ready' | 'reconnecting' | 'closed' = 'starting';
  /** Read through a function: `current` changes across an await, which narrowing can't see. */
  const isClosed = (): boolean => current === 'closed';
  let child: Child | null = null;
  let restarting: Promise<void> | null = null;
  const waiting = new Set<Waiting>();
  /** Children started but not yet ready: a close or killNow kills them too (review of #490, M2). */
  const spawning = new Map<ChildProcess, Promise<void>>();

  const clean = (line: string): string =>
    redactSecretShapes(redactTexts(line.slice(0, MAX_LINE), spec.secrets));
  const cancelled = (): SuiteError => ({
    code: 'CANCELLED',
    message: 'The tunnel was closed',
    retryable: false,
    data: { phase, tool },
  });

  /** Kills a child's tree once, and forgets its row when it has gone. */
  const stop = (started: Child): void => {
    for (const socket of started.piped) socket.resetAndDestroy();
    started.piped.clear();
    if (started.killed) return;
    started.killed = true;
    kill(started.pid);
    // The child may exit after the core closed its store: the row is then left for the next start's killLeftovers.
    void started.exited.then(() => deps.tracked.remove(owner, started.pid)).catch(() => undefined);
  };

  /**
   * One child, resolved once its ready line has come and `innerHost` has found its listener while it still runs;
   * rejected (its tree killed) on an exit, an error, the timeout or the tunnel closing.
   */
  const spawnChild = (innerPort: number | null): Promise<Child> =>
    new Promise((resolve, reject) => {
      if (controller.signal.aborted) {
        reject(suiteError('CANCELLED', 'The tunnel was closed', { data: { phase, tool } }));
        return;
      }
      const tail: string[] = [];
      let readyLine = false;
      let finished = false;
      let exitedEarly = false;
      let started: Child | null = null;
      const proc = spawn(spec.launch.program, [...spec.launch.prefixArgs, ...spec.argsFor(innerPort)], {
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: spec.env,
        ...(spec.cwd === undefined ? {} : { cwd: spec.cwd }),
        windowsHide: true,
      });
      const exited = new Promise<void>((done) => proc.once('close', () => done()));
      spawning.set(proc, exited);
      const onClose = (): void => fail(cancelled());
      controller.signal.addEventListener('abort', onClose, { once: true });
      const settle = (): void => {
        finished = true;
        clearTimeout(timer);
        spawning.delete(proc);
        controller.signal.removeEventListener('abort', onClose);
      };
      const fail = (error: SuiteError): void => {
        if (finished) return;
        settle();
        if (proc.pid !== undefined && proc.pid > 0) {
          kill(proc.pid);
          const pid = proc.pid;
          void exited.then(() => deps.tracked.remove(owner, pid));
        }
        reject(suiteError(error.code, error.message, { ...error }));
      };
      const timer = setTimeout(
        () =>
          fail({
            code: 'TIMEOUT',
            message: `${spec.label} didn't start within ${Math.round(readyTimeoutMs / 1000)} s`,
            retryable: true,
            data: { phase, tool, reason: 'timeout' },
          }),
        readyTimeoutMs,
      );
      proc.once('error', (error: NodeJS.ErrnoException) =>
        fail(
          error.code === 'ENOENT'
            ? {
                code: 'TOOL_NOT_FOUND',
                message: `${spec.launch.program} is no longer there`,
                retryable: false,
                data: { phase, tool, reason: 'toolMissing' },
              }
            : {
                code: 'TOOL_FAILED',
                message: `${spec.launch.program} couldn't start (${error.code ?? 'error'})`,
                retryable: false,
                data: { phase, tool, reason: 'exited' },
              },
        ),
      );
      proc.stdout?.on('error', () => undefined);
      proc.stderr?.on('error', () => undefined);
      proc.once('spawn', () => {
        // Never a pid of 0 or below: killing that would signal the core's own process group.
        const pid = proc.pid;
        if (pid === undefined || pid <= 0) return;
        // The identity `ps` reports after the spawn (a script shows its interpreter), for killLeftovers; not when the
        // child has already stopped (review of #490, L2).
        void identity(pid)
          .catch(() => null)
          .then((live) => {
            if (exitedEarly || (finished && started === null) || started?.killed) return;
            deps.tracked.add({
              kind: 'cloudTunnel',
              owner,
              pid,
              program: live?.program ?? spec.launch.program,
              startedAt: (live?.startedAt ?? new Date()).toISOString(),
            });
          });
      });
      const onLine = (raw: string): void => {
        const line = clean(raw);
        tail.push(line);
        if (tail.length > TAIL_LINES) tail.shift();
        deps.logger.debug(line, { connectionId: spec.connectionId, provider: spec.provider });
        if (finished) {
          if (started && spec.dropped?.(line)) dropped(started);
          return;
        }
        if (readyLine) return;
        const port = spec.ready(line);
        if (port === null) return;
        readyLine = true;
        // Ready only once its listener answers while it still runs (review of #490, M1); the timer still runs.
        void spec.innerHost(port).then(
          (host) => {
            if (finished) return;
            if (exitedEarly) {
              fail({ ...exitFailure(), retryable: true });
              return;
            }
            settle();
            started = { proc, pid: proc.pid ?? 0, host, port, exited, killed: false, piped: new Set() };
            resolve(started);
          },
          () =>
            fail({
              code: 'TOOL_FAILED',
              message: `${spec.label} started, but nothing accepted on its port`,
              retryable: true,
              data: { phase, tool, reason: 'badOutput' },
            }),
        );
      };
      readLines(proc.stdout, onLine, MAX_LINE);
      readLines(proc.stderr, onLine, MAX_LINE);
      let exitCode: number | null = null;
      const exitFailure = (): SuiteError => {
        const failure = cloudToolFailed(tool, phase, tail.join('\n'), exitCode, spec.failureContext);
        return { ...failure, retryable: !FINAL_REASONS.has(reasonOf(failure) ?? '') };
      };
      proc.once('exit', (code) => {
        exitCode = code;
        exitedEarly = !finished;
        if (!finished) {
          // After a ready line, innerHost's answer decides: it fails once it sees the exit.
          if (!readyLine) fail(exitFailure());
          return;
        }
        if (started) dropped(started);
      });
    });

  /** A start, with one more try on a new inner port when the tool reports the port in use. */
  const startOnce = async (): Promise<Child> => {
    try {
      return await spawnChild(await spec.innerPort());
    } catch (error) {
      if (reasonOf(error) !== 'portInUse' || controller.signal.aborted) throw error;
      return spawnChild(await spec.innerPort());
    }
  };

  /**
   * A start now, then with backoff while the failure is one a retry can fix and a socket still waits for it (review
   * of #490, L1: an idle broken connection spawns nothing).
   */
  const startWithRetry = async (): Promise<Child> => {
    try {
      return await startOnce();
    } catch (error) {
      if (controller.signal.aborted || !isSuiteError(error) || !error.retryable) throw error;
      return retryWithBackoff(
        () => {
          if (waiting.size === 0) throw IDLE;
          return startOnce();
        },
        { signal: controller.signal, ...(deps.random ? { random: deps.random } : {}) },
      );
    }
  };

  const pipe = (socket: Socket, to: Child): void => {
    const upstream = deps.socket();
    to.piped.add(socket);
    socket.once('close', () => {
      to.piped.delete(socket);
      upstream.destroy();
    });
    upstream.once('close', () => {
      if (!socket.destroyed) socket.resetAndDestroy();
    });
    socket.on('error', () => upstream.destroy());
    upstream.on('error', () => undefined);
    socket.pipe(upstream).pipe(socket);
    upstream.connect(to.port, to.host);
  };

  const flush = (to: Child): void => {
    for (const entry of [...waiting]) {
      waiting.delete(entry);
      clearTimeout(entry.timer);
      if (!entry.socket.destroyed) pipe(entry.socket, to);
    }
  };

  /** The child went away after ready: its sockets are reset, and the next socket starts another. */
  const dropped = (started: Child): void => {
    if (child !== started) return;
    child = null;
    stop(started);
    if (current === 'ready') current = 'reconnecting';
    deps.logger.info('A cloud tunnel dropped', { connectionId: spec.connectionId, provider: spec.provider });
  };

  const restart = async (): Promise<void> => {
    current = 'reconnecting';
    deps.onEvent({ type: 'reconnecting' });
    try {
      const next = await startWithRetry();
      if (isClosed()) {
        stop(next);
        return;
      }
      child = next;
      current = 'ready';
      deps.onEvent({ type: 'reconnected' });
      flush(next);
    } catch (error) {
      // Nobody waits any more: stay reconnecting, and let the next socket start again.
      if (isClosed() || error === IDLE) return;
      const reason: SuiteError = isSuiteError(error)
        ? {
            code: error.code,
            message: error.message,
            retryable: false,
            ...(error.data ? { data: error.data } : {}),
          }
        : { code: 'TOOL_FAILED', message: String(error), retryable: false };
      await shutdown(reason);
    } finally {
      restarting = null;
    }
  };

  const wait = (socket: Socket): void => {
    const entry: Waiting = {
      socket,
      timer: setTimeout(() => {
        waiting.delete(entry);
        socket.resetAndDestroy();
      }, deps.waitMs),
    };
    waiting.add(entry);
    socket.once('close', () => {
      clearTimeout(entry.timer);
      waiting.delete(entry);
    });
  };

  const accept = (socket: Socket): void => {
    socket.on('error', () => undefined);
    if (current === 'closed') {
      socket.destroy();
      return;
    }
    if (current === 'ready' && child) {
      pipe(socket, child);
      return;
    }
    wait(socket);
    if (current !== 'starting') restarting ??= restart();
  };

  const listener = await listenLoopback(accept, 0);

  /**
   * Closes everything once, and says so (with why, when a restart failed for good); a first start that failed says
   * nothing, as its caller gets the error.
   */
  async function shutdown(error?: SuiteError, announce = true): Promise<void> {
    if (current === 'closed') return;
    current = 'closed';
    deps.signal.removeEventListener('abort', onAbort);
    // Fails every start in flight, which kills its child (review of #490, M2).
    controller.abort();
    for (const entry of [...waiting]) {
      clearTimeout(entry.timer);
      entry.socket.resetAndDestroy();
    }
    waiting.clear();
    const exits = [...spawning.values()];
    const last = child;
    child = null;
    if (last) {
      stop(last);
      exits.push(last.exited);
    }
    // After the piped sockets are reset: closing the listener waits for its connections.
    await listener.close();
    await Promise.race([Promise.all(exits), new Promise((done) => setTimeout(done, EXIT_WAIT_MS).unref())]);
    if (announce) deps.onEvent(error ? { type: 'closed', error } : { type: 'closed' });
  }

  const tunnel: CloudTunnel = {
    localHost: '127.0.0.1',
    localPort: listener.port,
    label: spec.label,
    state: () => (current === 'starting' ? 'reconnecting' : current),
    killNow() {
      for (const proc of spawning.keys()) if (proc.pid !== undefined && proc.pid > 0) kill(proc.pid);
      if (child && !child.killed) {
        child.killed = true;
        kill(child.pid);
      }
    },
    close: () => shutdown(),
  };

  if (deps.signal.aborted) {
    await listener.close();
    throw suiteError('CANCELLED', 'The tunnel was cancelled');
  }
  deps.signal.addEventListener('abort', onAbort, { once: true });
  deps.onCreated?.(tunnel);
  let first: Child;
  try {
    first = await startOnce();
  } catch (error) {
    await shutdown(undefined, false);
    throw error;
  }
  if (isClosed()) {
    stop(first);
    throw suiteError('CANCELLED', 'The tunnel was cancelled');
  }
  child = first;
  current = 'ready';
  flush(first);
  return tunnel;
}
