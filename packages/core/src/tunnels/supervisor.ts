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
  provider: 'awsSsm' | 'kubernetes';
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

/**
 * Starts the tunnel: the core's listener, then the first child, resolved once it's ready. Rejects (and leaves nothing
 * running) when the first start fails, with the classified TOOL_FAILED, TOOL_NOT_FOUND or TIMEOUT.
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

  const clean = (line: string): string =>
    redactSecretShapes(redactTexts(line.slice(0, MAX_LINE), spec.secrets));

  /** Kills a child's tree once, and forgets its row when it has gone. */
  const stop = (started: Child): void => {
    for (const socket of started.piped) socket.resetAndDestroy();
    started.piped.clear();
    if (started.killed) return;
    started.killed = true;
    kill(started.pid);
    void started.exited.then(() => deps.tracked.remove(owner, started.pid));
  };

  /** One child, resolved on its ready line; rejected (its tree killed) on an exit, an error or the timeout. */
  const spawnChild = (innerPort: number | null): Promise<Child> =>
    new Promise((resolve, reject) => {
      const tail: string[] = [];
      let settled = false;
      let failed = false;
      let started: Child | null = null;
      const proc = spawn(spec.launch.program, [...spec.launch.prefixArgs, ...spec.argsFor(innerPort)], {
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: spec.env,
        ...(spec.cwd === undefined ? {} : { cwd: spec.cwd }),
        windowsHide: true,
      });
      const exited = new Promise<void>((done) => proc.once('close', () => done()));
      const fail = (error: SuiteError): void => {
        if (failed || started) return;
        settled = true;
        failed = true;
        clearTimeout(timer);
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
        // The identity `ps` reports after the spawn (a script shows its interpreter), for killLeftovers.
        void identity(pid)
          .catch(() => null)
          .then((live) => {
            if (failed) return;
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
        if (!settled) {
          const port = spec.ready(line);
          if (port === null) return;
          settled = true;
          clearTimeout(timer);
          const pid = proc.pid ?? 0;
          void spec.innerHost(port).then(
            (host) => {
              started = { proc, pid, host, port, exited, killed: false, piped: new Set() };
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
          return;
        }
        if (started && spec.dropped?.(line)) dropped(started);
      };
      readLines(proc.stdout, onLine, MAX_LINE);
      readLines(proc.stderr, onLine, MAX_LINE);
      proc.once('exit', (code) => {
        if (!settled) {
          const failure = cloudToolFailed(tool, phase, tail.join('\n'), code, spec.failureContext);
          fail({ ...failure, retryable: !FINAL_REASONS.has(reasonOf(failure) ?? '') });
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

  /** A start now, then with backoff while the failure is one a retry can fix. */
  const startWithRetry = async (): Promise<Child> => {
    try {
      return await startOnce();
    } catch (error) {
      if (controller.signal.aborted || !isSuiteError(error) || !error.retryable) throw error;
      return retryWithBackoff(() => startOnce(), {
        signal: controller.signal,
        ...(deps.random ? { random: deps.random } : {}),
      });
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
      if (isClosed()) return;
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

  const accept = (socket: Socket): void => {
    socket.on('error', () => undefined);
    if (current === 'closed' || current === 'starting') {
      if (current === 'closed') socket.destroy();
      else wait(socket);
      return;
    }
    if (current === 'ready' && child) {
      pipe(socket, child);
      return;
    }
    wait(socket);
    restarting ??= restart();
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

  const listener = await listenLoopback(accept, 0);

  const tunnel: CloudTunnel = {
    localHost: '127.0.0.1',
    localPort: listener.port,
    label: spec.label,
    state: () => (current === 'starting' ? 'reconnecting' : current),
    killNow() {
      if (child && !child.killed) {
        child.killed = true;
        kill(child.pid);
      }
    },
    close: () => shutdown(),
  };

  /** Closes everything once, and says so (with why, when a restart failed for good). */
  async function shutdown(error?: SuiteError): Promise<void> {
    if (current === 'closed') return;
    current = 'closed';
    deps.signal.removeEventListener('abort', onAbort);
    controller.abort();
    for (const entry of [...waiting]) {
      clearTimeout(entry.timer);
      entry.socket.resetAndDestroy();
    }
    waiting.clear();
    await listener.close();
    const last = child;
    child = null;
    if (last) {
      stop(last);
      await Promise.race([last.exited, new Promise((done) => setTimeout(done, EXIT_WAIT_MS).unref())]);
    }
    deps.onEvent(error ? { type: 'closed', error } : { type: 'closed' });
  }

  if (deps.signal.aborted) {
    await listener.close();
    throw suiteError('CANCELLED', 'The tunnel was cancelled');
  }
  deps.signal.addEventListener('abort', onAbort, { once: true });
  try {
    child = await startOnce();
  } catch (error) {
    current = 'closed';
    deps.signal.removeEventListener('abort', onAbort);
    controller.abort();
    await listener.close();
    throw error;
  }
  if (isClosed()) {
    stop(child);
    throw suiteError('CANCELLED', 'The tunnel was cancelled');
  }
  current = 'ready';
  flush(child);
  return tunnel;
}
