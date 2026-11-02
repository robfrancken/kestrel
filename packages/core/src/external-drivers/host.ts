import type { ChildProcess } from 'node:child_process';

import { suiteError, type SuiteError, type SuiteErrorException } from '@suite/contracts';
import { createStreamTransport, type ProtocolTransport } from '@suite/driver-api/protocol';

import { killPidTreeNow, killProcessTree, spawnInGroup } from '#core/jobs/process-tree';
import type { Logger } from '#core/services';
import type { DriverHostHandle } from './adapter/descriptor';
import { createProtocolClient, type ProtocolClient } from './client';
import { driverEnvironment } from './env';
import type { LaunchSpec, Unavailable } from './launch';
import { DRIVER_LABEL_MAX_CHARS } from './limits';
import { createSecretSet } from './secrets';
import { createStderrLog } from './stderr';
import { createActivity, createCrashBackoff } from './supervision';

// One external driver's process (WP 5.1 §3.2). Nothing starts until the first call needs it. A start hashes the
// binary against the manifest, spawns it without a shell, in a process group, with the allowlisted environment, and
// does the handshake within 10 s. Every session and engine of the driver shares the process.
//
// The child can't crash the core: the spawn's `error` (the binary vanished or lost its execute bit), stdin's `error`
// (EPIPE: the driver died mid-write), a driver that stops reading (past 32 MiB waiting, the transport's violation), a
// line that isn't protocol, and an exit all end the connection: every pending call rejects with CONNECTION_LOST
// (`crashed`, `exited` or `protocol`), and the process tree is killed. Nothing restarts on its own: the next call
// starts the driver again, and after 3 crashes within 60 s starts wait 1 s, 5 s, 30 s, then 60 s. Five minutes with no
// session and no call stops it; so does the core's close: `shutdown`, `exit` and stdin's end, then the tree is killed
// after 2 s more.

/** The handshake's limit. */
export const HANDSHAKE_TIMEOUT_MS = 10_000;
/** Idle: no session and no call in flight. */
export const IDLE_STOP_MS = 5 * 60_000;
/** How long `stop` waits for `shutdown`'s answer, and then for the process to exit, before it kills the tree. */
export const STOP_GRACE_MS = 2_000;

export interface DriverHostSpec {
  driverId: string;
  version: string;
  /** For messages: the driver's name as its engines show it. */
  displayName: string;
  engines: readonly string[];
  /** Null when discovery found it can't start here (`unavailable` says why). */
  launch: LaunchSpec | null;
  unavailable: Unavailable | null;
}

export interface HostDeps {
  logger: Logger;
  /** Hashes the binary against the manifest (`verifyBinary`); rejects UNSUPPORTED `integrity`. */
  verify(launch: LaunchSpec): Promise<void>;
  spawn?: typeof spawnInGroup;
  idleMs?: number;
  handshakeMs?: number;
  now?: () => number;
  /** Called with each process's pid once its handshake passed, and again once it is gone (leftovers, Step 6). */
  onProcess?: (pid: number, running: boolean) => void;
}

export interface DriverHost extends DriverHostHandle {
  /** Stops the process, if one runs: `shutdown`, `exit`, stdin's end, then the tree killed. */
  stop(): Promise<void>;
  /** The running process's pid, for tests. */
  pid(): number | null;
  /**
   * Kills every process now, without waiting: stdin ends and the process group gets SIGKILL (taskkill on Windows). For
   * a core about to exit, where no timer or answer would arrive (review of #493, H2).
   */
  killAll(): void;
}

type EndReason = 'crashed' | 'exited' | 'protocol';

interface Running {
  child: ChildProcess | null;
  client: ProtocolClient | null;
  ready: Promise<ProtocolClient>;
  startedAt: number;
  /** Resolves once the process has exited and its streams closed (or never started). */
  exited: Promise<void>;
  /** The process has exited. */
  gone: boolean;
  /** `end` has run. */
  ended: boolean;
  /** This process's sessions and calls, for its idle stop: its own, so an old process's late calls can't count. */
  activity: ReturnType<typeof createActivity>;
}

const lost = (reason: EndReason, message: string): SuiteErrorException =>
  suiteError('CONNECTION_LOST', message, { data: { reason } });

export function createDriverHost(spec: DriverHostSpec, deps: HostDeps): DriverHost {
  const now = deps.now ?? Date.now;
  const spawn = deps.spawn ?? spawnInGroup;
  const idleMs = deps.idleMs ?? IDLE_STOP_MS;
  const handshakeMs = deps.handshakeMs ?? HANDSHAKE_TIMEOUT_MS;
  const secrets = createSecretSet();
  const fields = { driverId: spec.driverId, version: spec.version };
  const bulk = new Map<string, boolean>();
  let unavailable: Unavailable | null = spec.unavailable;
  let current: Running | null = null;
  const backoff = createCrashBackoff(now);
  /** Every process spawned and not yet exited, the one stopping included. */
  const live = new Set<Running>();

  const refused = (why: Unavailable): SuiteErrorException =>
    suiteError('UNSUPPORTED', why.message, { data: { reason: why.reason } });

  /** The process ended (or must): pending calls fail, the tree goes, and an unexpected end counts as a crash. */
  function end(running: Running, reason: EndReason, message: string, expected: boolean): void {
    if (running.ended) return;
    running.ended = true;
    if (current === running) current = null;
    running.client?.close(lost(reason, message));
    if (!running.gone && running.child) killProcessTree(running.child, STOP_GRACE_MS);
    if (!expected) backoff.crashed(running.startedAt);
    running.activity.reset();
  }

  let stopping: Running | null = null;

  function start(launch: LaunchSpec): Running {
    let settleExit: () => void = () => undefined;
    const running: Running = {
      child: null,
      client: null,
      ready: Promise.resolve(null as never),
      startedAt: now(),
      exited: new Promise<void>((resolve) => (settleExit = resolve)),
      gone: false,
      ended: false,
      activity: createActivity(idleMs, () => {
        if (current === running) void stop();
      }),
    };
    running.ready = (async () => {
      try {
        await deps.verify(launch);
      } catch (error) {
        // A changed binary never runs, and the driver is listed unavailable until a start succeeds.
        if ((error as SuiteError).data?.['reason'] === 'integrity')
          unavailable = { reason: 'integrity', message: (error as SuiteError).message };
        settleExit();
        throw error;
      }
      let child: ChildProcess;
      try {
        child = spawn(launch.command, launch.args, {
          cwd: launch.cwd,
          env: driverEnvironment(),
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false,
          windowsHide: true,
        });
      } catch {
        settleExit();
        throw lost('crashed', `The ${spec.displayName} driver couldn’t start`);
      }
      running.child = child;
      live.add(running);
      const stderr = createStderrLog({
        driverId: spec.driverId,
        logger: deps.logger,
        redact: secrets.redact,
        longestSecret: secrets.longest,
      });
      child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk));
      child.stderr?.on('error', () => undefined);
      child.stdout?.on('error', () => undefined);
      let spawnFailed: Error | null = null;
      child.on('error', (error) => {
        // ENOENT, EACCES: the binary vanished or lost its execute bit after the check. Logged once, never thrown.
        spawnFailed ??= error;
        deps.logger.warn('An external driver failed to start or stopped', {
          ...fields,
          code: (error as NodeJS.ErrnoException).code ?? 'unknown',
        });
        if (child.pid === undefined) {
          running.gone = true;
          live.delete(running);
          settleExit();
        }
        end(running, 'crashed', `The ${spec.displayName} driver couldn’t start`, false);
      });
      child.stdin?.on('error', () => {
        // EPIPE: the driver died while the host was writing to it.
        end(running, 'crashed', `The ${spec.displayName} driver stopped unexpectedly`, false);
      });
      child.on('close', (code, signal) => {
        live.delete(running);
        stderr.end();
        running.gone = true;
        settleExit();
        if (child.pid !== undefined) deps.onProcess?.(child.pid, false);
        const expected = stopping === running;
        const clean = code === 0 && signal === null;
        end(
          running,
          expected || clean ? 'exited' : 'crashed',
          expected || clean
            ? `The ${spec.displayName} driver stopped`
            : `The ${spec.displayName} driver stopped unexpectedly`,
          expected,
        );
      });
      if (!child.stdout || !child.stdin)
        throw lost('crashed', `The ${spec.displayName} driver couldn’t start`);

      const inner = createStreamTransport(child.stdout, child.stdin);
      // The host decides how the connection ended (the exit code says crashed or exited), so the client hears of
      // the stream's end only through `end`; a driver that closes stdout but keeps running is stopped.
      const transport: ProtocolTransport = {
        send: (message) => inner.send(message),
        onMessage: (cb) => inner.onMessage(cb),
        onError: (cb) => inner.onError(cb),
        onClose: () => () => undefined,
        close: () => inner.close(),
      };
      inner.onClose(() => {
        if (!running.gone && stopping !== running) killProcessTree(child, STOP_GRACE_MS);
      });
      const client = createProtocolClient(transport, {
        redact: secrets.redact,
        onViolation: (reason) =>
          deps.logger.warn('An external driver broke the protocol', { ...fields, reason }),
      });
      running.client = client;
      // A violation (or any end the client saw first) kills the process; a stop lets it exit first (`stop`).
      client.onClose(() => {
        if (!running.gone && stopping !== running) killProcessTree(child, STOP_GRACE_MS);
        if (current === running) current = null;
      });
      if (spawnFailed) throw lost('crashed', `The ${spec.displayName} driver couldn’t start`);

      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const handshake = await Promise.race([
          client.initialize(spec.engines),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              const message = `The ${spec.displayName} driver didn’t finish its handshake within ${handshakeMs / 1000} s`;
              unavailable = { reason: 'handshake', message };
              const error = suiteError('UNSUPPORTED', message, { data: { reason: 'handshake' } });
              client.close(error);
              reject(error);
            }, handshakeMs);
          }),
        ]);
        unavailable = null;
        for (const engine of handshake.engines) bulk.set(engine.id, engine.bulkTables);
        // After the handshake, not at the spawn: a script has run its interpreter by then, so its identity is the one
        // it keeps (an identity read at the spawn can still be `/usr/bin/env`).
        if (child.pid !== undefined && !running.gone) deps.onProcess?.(child.pid, true);
        deps.logger.info('External driver started', {
          ...fields,
          pid: child.pid ?? null,
          name: handshake.driver.name.slice(0, DRIVER_LABEL_MAX_CHARS),
          driverVersion: handshake.driver.version.slice(0, DRIVER_LABEL_MAX_CHARS),
        });
      } catch (error) {
        const data = (error as SuiteError).data;
        const reason = data?.['reason'];
        if ((error as SuiteError).code === 'UNSUPPORTED' && (reason === 'handshake' || reason === 'protocol'))
          unavailable = { reason, message: (error as SuiteError).message };
        end(running, 'protocol', `The ${spec.displayName} driver failed its handshake`, true);
        throw error;
      } finally {
        clearTimeout(timer);
      }
      running.activity.touch();
      return running.activity.track(client);
    })();
    // A start that failed is gone: the next call tries again.
    running.ready.catch(() => {
      if (current === running) current = null;
    });
    return running;
  }

  async function stop(): Promise<void> {
    const running = current;
    if (!running) return;
    stopping = running;
    current = null;
    running.activity.reset();
    const client = await running.ready.catch(() => null);
    const { child } = running;
    if (!child || running.gone) return;
    if (client && !client.closed) {
      await client.request('shutdown', {}, { timeoutMs: STOP_GRACE_MS }).catch(() => undefined);
      client.notify('exit', {});
      client.close(lost('exited', `The ${spec.displayName} driver stopped`));
    }
    child.stdin?.end();
    const timeout = <T>(ms: number, value: T) =>
      new Promise<T>((resolve) => setTimeout(() => resolve(value), ms).unref?.());
    const done = await Promise.race([running.exited.then(() => true), timeout(STOP_GRACE_MS, false)]);
    if (!done) {
      killProcessTree(child, 0);
      await Promise.race([running.exited, timeout(STOP_GRACE_MS, undefined)]);
    }
    deps.logger.info('External driver stopped', fields);
  }

  return {
    secrets,
    state: () => ({ unavailable }),
    bulkTables: (engine) => bulk.get(engine) ?? false,
    client() {
      const { launch } = spec;
      if (!launch)
        return Promise.reject(refused(unavailable ?? { reason: 'integrity', message: 'Unavailable' }));
      if (current) return current.ready;
      const wait = backoff.wait();
      if (wait > 0)
        return Promise.reject(
          suiteError(
            'CONNECTION_REFUSED',
            `The ${spec.displayName} driver stopped unexpectedly. It can start again in ${Math.ceil(wait / 1000)} s.`,
          ),
        );
      current = start(launch);
      return current.ready;
    },
    stop,
    pid: () => current?.child?.pid ?? null,
    killAll() {
      for (const running of live) {
        stopping = running;
        running.activity.reset();
        running.child?.stdin?.end();
        const pid = running.child?.pid;
        if (pid !== undefined) killPidTreeNow(pid);
      }
      current = null;
    },
  };
}
