import { chmod, mkdir, open, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { isSuiteError, SITE_PROBLEMS, type SiteProblem } from '@suite/contracts';

import { childEnv } from '#core/runtimes';
import type { AppStore, NativeServiceRow } from '#core/store/types';
import { sameProcess, type ProcessIdentity } from '../identity';
import { LOG_ROTATE_BYTES } from '../logs';
import { afterExit } from '../machine';
import type { SpawnedProcess } from '../supervisor';
import { sitesError } from '../view';
import type { Argv, NativeContext, NativeKind } from './config';
import { privateFolder } from './folders';

// The native instances' supervisor (local sites Phase 3 plan §3.3), built from the sites supervisor's helpers: an
// instance runs in its own process group with its output in its log, readiness is a TCP connect to its port (90 s, an
// initialisation included), and a crash restarts with the sites backoff (machine.ts). Stop runs the kind's stop
// command, and only when that didn't end it within 10 s is the group signalled: SIGTERM, then SIGKILL 5 s later
// (taskkill on Windows). Quitting with sites.stopOnQuit stops what this session started, detached, and nothing else.
// At start an instance the last core left running is re-adopted only while its identity matches its record; otherwise
// the record forgets its process and nothing is killed. Its folders and files are the user's alone (0700, 0600).

const READY_WITHIN_MS = 90_000;
const READY_POLL_MS = 250;
const SLOW_READY_POLL_MS = 2000;
const INIT_TIMEOUT_MS = 120_000;
const STOP_COMMAND_MS = 10_000;
const KILL_GRACE_MS = 5000;
const ADOPTED_POLL_MS = 2000;
const STATE_GAP_MS = 250;

export type NativeRunState = 'stopped' | 'starting' | 'running' | 'stopping' | 'crashed';

export interface NativeRuntimeState {
  state: NativeRunState;
  pid: number | null;
  problem: SiteProblem | null;
}

export interface NativeSupervisorDeps {
  store: Pick<AppStore, 'nativeServices' | 'settings'>;
  /** Spawns a command in its own group, writing to `output`; resolves once it runs. */
  spawn(
    argv: Argv,
    options: { cwd: string; env: NodeJS.ProcessEnv; output: number },
  ): Promise<SpawnedProcess>;
  /** Runs a command to its end (initdb, pg_ctl stop): its exit code, or null when it failed to run or timed out. */
  run(
    argv: Argv,
    options: { cwd: string; env: NodeJS.ProcessEnv; output: number; timeoutMs: number },
  ): Promise<number | null>;
  /** Starts a command that outlives the core (a stop on quit), without waiting for it. */
  detached(argv: Argv, options: { cwd: string; env: NodeJS.ProcessEnv }): void;
  stopTree(pid: number, graceMs: number): void;
  isAlive(pid: number): boolean;
  identity(pid: number): Promise<ProcessIdentity | null>;
  /** Whether something accepts connections on the loopback port. */
  answers(port: number): Promise<boolean>;
  /** An instance's state changed (at most 4 times a second). */
  changed(id: string): void;
  platform: NodeJS.Platform;
}

export interface NativeSupervisor {
  /** Spawns the instance, setting up an empty data folder first; resolves once it runs, before it is ready. */
  start(ctx: NativeContext, kind: NativeKind): Promise<void>;
  stop(id: string): Promise<void>;
  state(id: string): NativeRuntimeState;
  /** Re-adopts what the last core left running; `resolve` gives a record its context, or null when it has none. */
  adopt(resolve: (row: NativeServiceRow) => { ctx: NativeContext; kind: NativeKind } | null): Promise<void>;
  /** Whether a running instance runs a program inside `dir` (a managed runtime's folder). */
  uses(dir: string): boolean;
  /** The core is closing: with sites.stopOnQuit, stops what this session started. */
  close(): void;
}

interface Running {
  pid: number;
  exited: Promise<number | null>;
  /** The last core started it. */
  adopted: boolean;
  unwatch?: () => void;
}

interface Instance {
  ctx: NativeContext;
  kind: NativeKind;
  state: NativeRunState;
  problem: SiteProblem | null;
  running: Running | null;
  exits: number[];
  /** Each launch and stop starts a generation: an older one's timers and exit are ignored. */
  generation: number;
  timers: Set<NodeJS.Timeout>;
  stopping: Promise<void> | null;
}

const TIMED_OUT = Symbol('timed out');

/** Resolves with `promise`, or with TIMED_OUT after `ms`. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(TIMED_OUT), ms);
    void promise.then((value) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}

const problemOf = (error: unknown): SiteProblem | null => {
  const reason = isSuiteError(error) ? (error.data as { reason?: unknown } | undefined)?.reason : undefined;
  return (SITE_PROBLEMS as readonly unknown[]).includes(reason) ? (reason as SiteProblem) : null;
};

const clock = (date: Date): string => date.toTimeString().slice(0, 8);

/** {brand}'s child environment, less what the kind leaves out (Mailpit's MP_ variables). */
const envOf = (kind: NativeKind): NodeJS.ProcessEnv => kind.env?.(childEnv()) ?? childEnv();

/** The folder exists and is the user's alone, whatever it was before. */
async function ownFolder(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
}

const isEmpty = async (dir: string): Promise<boolean> => (await readdir(dir)).length === 0;

/** The instance's log, rotated once past 5 MiB, opened to append; the caller closes it. */
async function openLog(ctx: NativeContext) {
  await ownFolder(path.dirname(ctx.log));
  const size = await stat(ctx.log).then(
    (info) => info.size,
    () => 0,
  );
  if (size > LOG_ROTATE_BYTES) await rename(ctx.log, `${ctx.log}.1`);
  const handle = await open(ctx.log, 'a', 0o600);
  return {
    fd: handle.fd,
    note: (text: string) => handle.write(`${text}\n`).then(() => undefined),
    close: () => handle.close(),
  };
}

export function createNativeSupervisor(deps: NativeSupervisorDeps): NativeSupervisor {
  const instances = new Map<string, Instance>();
  const told = new Map<string, number>();
  const telling = new Map<string, NodeJS.Timeout>();
  const settings = () => deps.store.settings.get();

  function tell(id: string): void {
    if (telling.has(id)) return;
    const wait = (told.get(id) ?? 0) + STATE_GAP_MS - Date.now();
    const now = (): void => {
      telling.delete(id);
      told.set(id, Date.now());
      deps.changed(id);
    };
    if (wait <= 0) now();
    else telling.set(id, setTimeout(now, wait));
  }

  function instanceOf(ctx: NativeContext, kind: NativeKind): Instance {
    let instance = instances.get(ctx.id);
    if (!instance) {
      instance = {
        ctx,
        kind,
        state: 'stopped',
        problem: null,
        running: null,
        exits: [],
        generation: 0,
        timers: new Set(),
        stopping: null,
      };
      instances.set(ctx.id, instance);
    }
    // A start may bring a newer runtime or another port.
    if (instance.running === null) Object.assign(instance, { ctx, kind });
    return instance;
  }

  function set(instance: Instance, state: NativeRunState, problem: SiteProblem | null): void {
    instance.state = state;
    instance.problem = problem;
    tell(instance.ctx.id);
  }

  function later(instance: Instance, ms: number, run: () => void): void {
    const generation = instance.generation;
    const timer = setTimeout(() => {
      instance.timers.delete(timer);
      if (instance.generation === generation) run();
    }, ms);
    instance.timers.add(timer);
  }

  function cancel(instance: Instance): number {
    for (const timer of instance.timers) clearTimeout(timer);
    instance.timers.clear();
    return ++instance.generation;
  }

  const rowOf = (id: string): NativeServiceRow | undefined =>
    deps.store.nativeServices.list().find((row) => row.id === id);

  /** Records the running process (or that none runs) on the instance's row, making the row if it has none. */
  function record(ctx: NativeContext, run: Pick<NativeServiceRow, 'pid' | 'startedAt' | 'program'>): void {
    const row = rowOf(ctx.id);
    deps.store.nativeServices.put({
      id: ctx.id,
      kind: ctx.kind,
      line: ctx.line,
      version: ctx.version,
      port: ctx.port,
      uiPort: ctx.uiPort,
      stopRequested: false,
      createdAt: row?.createdAt ?? new Date().toISOString(),
      ...(row ?? {}),
      ...run,
    });
  }

  const forgetProcess = (id: string): void => {
    const row = rowOf(id);
    if (row)
      deps.store.nativeServices.put({
        ...row,
        pid: null,
        startedAt: null,
        program: null,
        stopRequested: false,
      });
  };

  /** The folders, a first initialisation of an empty data folder, and the generated config files. */
  async function prepare(ctx: NativeContext, kind: NativeKind, log: Awaited<ReturnType<typeof openLog>>) {
    for (const dir of [ctx.dir, ctx.data, ...(kind.folders?.(ctx) ?? [])]) await ownFolder(dir);
    // A run folder moved out to /tmp for a short socket path (folders.ts) must be the user's own at both levels.
    if (path.dirname(ctx.run) === ctx.dir) await ownFolder(ctx.run);
    else await privateFolder(ctx.run, process.getuid?.() ?? -1);
    const init = kind.init(ctx);
    if (init !== null && (await isEmpty(ctx.data))) {
      await log.note(`— setting up ${ctx.id}’s data folder —`);
      for (const argv of init) {
        const code = await deps.run(argv, {
          cwd: ctx.dir,
          env: envOf(kind),
          output: log.fd,
          timeoutMs: INIT_TIMEOUT_MS,
        });
        if (code !== 0) {
          // A half-made data folder would be taken for a set-up one next time.
          await rm(ctx.data, { recursive: true, force: true });
          await ownFolder(ctx.data);
          throw sitesError(
            'IO_ERROR',
            `${ctx.id} couldn’t set up its data folder`,
            'spawnFailed',
            'Its log says why.',
          );
        }
      }
    }
    for (const file of kind.config(ctx)) await writeFile(file.file, file.text, { mode: 0o600 });
  }

  async function recordIdentity(instance: Instance): Promise<void> {
    const running = instance.running;
    if (running === null) return;
    const identity = await deps.identity(running.pid);
    if (identity === null || instance.running !== running) return;
    // The start time as the OS reports it, so the next core compares like with like.
    record(instance.ctx, {
      pid: running.pid,
      program: identity.program,
      startedAt: identity.startedAt.toISOString(),
    });
  }

  function awaitReady(instance: Instance): void {
    const deadline = Date.now() + READY_WITHIN_MS;
    const check = async (): Promise<void> => {
      const generation = instance.generation;
      const up = await deps.answers(instance.ctx.port);
      if (instance.generation !== generation || instance.running === null) return;
      if (up) {
        set(instance, 'running', null);
        return;
      }
      const late = Date.now() >= deadline;
      if (late && instance.problem !== 'notReady') set(instance, 'starting', 'notReady');
      later(instance, late ? SLOW_READY_POLL_MS : READY_POLL_MS, () => void check());
    };
    later(instance, READY_POLL_MS, () => void check());
  }

  /** An exit while it should run: a restart after the backoff, or crashed (§3.3, machine.ts). */
  function exited(instance: Instance): void {
    instance.running?.unwatch?.();
    instance.running = null;
    forgetProcess(instance.ctx.id);
    const { recent, outcome } = afterExit(instance.exits, Date.now(), settings()['sites.autoRestart']);
    instance.exits = recent;
    if (outcome.kind === 'restart') {
      set(instance, 'starting', null);
      later(instance, outcome.delayMs, () => void relaunch(instance));
      return;
    }
    set(instance, 'crashed', outcome.crashLoop ? 'crashLoop' : null);
  }

  async function launch(instance: Instance): Promise<void> {
    const generation = cancel(instance);
    const current = () => instance.generation === generation;
    set(instance, 'starting', null);
    const { ctx, kind } = instance;
    const log = await openLog(ctx);
    let child: SpawnedProcess;
    try {
      await prepare(ctx, kind, log);
      if (!current()) return;
      const ports = [`port ${ctx.port}`, ...(ctx.uiPort === null ? [] : [`UI ${ctx.uiPort}`])];
      await log.note(`— started ${clock(new Date())} · ${ctx.id} · ${ports.join(' · ')} —`);
      child = await deps
        .spawn(kind.run(ctx), { cwd: ctx.dir, env: envOf(kind), output: log.fd })
        .catch(() => {
          throw sitesError('IO_ERROR', `${ctx.id} could not be started`, 'spawnFailed', 'Its log says why.');
        });
    } finally {
      await log.close();
    }
    if (!current()) {
      deps.stopTree(child.pid, KILL_GRACE_MS);
      return;
    }
    record(ctx, { pid: child.pid, startedAt: new Date().toISOString(), program: '' });
    instance.running = { pid: child.pid, exited: child.exited, adopted: false };
    // Now, not once it's ready: a core that dies while it starts must find it again, not crash-loop on its data lock.
    void recordIdentity(instance);
    void child.exited.then(() => {
      if (current()) exited(instance);
    });
    awaitReady(instance);
  }

  async function relaunch(instance: Instance): Promise<void> {
    try {
      await launch(instance);
    } catch (error) {
      set(instance, 'crashed', problemOf(error));
    }
  }

  function stopInstance(instance: Instance): Promise<void> {
    if (instance.stopping) return instance.stopping;
    cancel(instance);
    const running = instance.running;
    if (running === null) {
      if (instance.state !== 'stopped') set(instance, 'stopped', null);
      return Promise.resolve();
    }
    set(instance, 'stopping', null);
    instance.stopping = (async () => {
      const row = rowOf(instance.ctx.id);
      // What the last core started is stopped only while it still is that process.
      if (
        running.adopted &&
        !sameProcess(
          { program: row?.program ?? '', startedAt: row?.startedAt ?? '' },
          await deps.identity(running.pid),
        )
      ) {
        running.unwatch?.();
        instance.running = null;
        forgetProcess(instance.ctx.id);
        set(instance, 'stopped', null);
        return;
      }
      const stop = instance.kind.stop(instance.ctx);
      let ended = false;
      if (stop !== null) {
        const log = await openLog(instance.ctx);
        try {
          await deps.run(stop, {
            cwd: instance.ctx.dir,
            env: envOf(instance.kind),
            output: log.fd,
            timeoutMs: STOP_COMMAND_MS,
          });
        } finally {
          await log.close();
        }
        ended = (await within(running.exited, STOP_COMMAND_MS)) !== TIMED_OUT;
      }
      if (!ended) {
        deps.stopTree(running.pid, KILL_GRACE_MS);
        await within(running.exited, KILL_GRACE_MS + 2000);
      }
      running.unwatch?.();
      instance.running = null;
      forgetProcess(instance.ctx.id);
      set(instance, 'stopped', null);
    })().finally(() => {
      instance.stopping = null;
    });
    return instance.stopping;
  }

  /** A process this core didn't spawn: it has exited, for this core, once its pid is gone. */
  function watchPid(pid: number): { exited: Promise<null>; unwatch: () => void } {
    let timer: NodeJS.Timeout | undefined;
    let done = false;
    const exited = new Promise<null>((resolve) => {
      const check = () => {
        if (done) return;
        if (!deps.isAlive(pid)) {
          done = true;
          resolve(null);
          return;
        }
        timer = setTimeout(check, ADOPTED_POLL_MS);
      };
      timer = setTimeout(check, ADOPTED_POLL_MS);
    });
    return {
      exited,
      unwatch: () => {
        done = true;
        clearTimeout(timer);
      },
    };
  }

  const isInside = (dir: string, file: string): boolean => {
    const relative = path.relative(dir, file);
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
  };

  return {
    async start(ctx, kind) {
      const instance = instanceOf(ctx, kind);
      if (instance.stopping) await instance.stopping;
      if (instance.running !== null || instance.state === 'starting') return;
      instance.exits = [];
      try {
        await launch(instance);
      } catch (error) {
        if (instance.running === null) set(instance, 'stopped', problemOf(error));
        throw error;
      }
    },

    async stop(id) {
      const instance = instances.get(id);
      if (instance) await stopInstance(instance);
    },

    state(id) {
      const instance = instances.get(id);
      return instance
        ? { state: instance.state, pid: instance.running?.pid ?? null, problem: instance.problem }
        : { state: 'stopped', pid: null, problem: null };
    },

    async adopt(resolve) {
      for (const row of deps.store.nativeServices.list()) {
        if (row.pid === null) continue;
        const recorded = { program: row.program ?? '', startedAt: row.startedAt ?? '' };
        const found = sameProcess(recorded, await deps.identity(row.pid)) ? resolve(row) : null;
        if (found === null) {
          // Someone else's process now, gone, or nothing to stop it with: the record forgets it, nothing is killed.
          forgetProcess(row.id);
          continue;
        }
        const instance = instanceOf(found.ctx, found.kind);
        const generation = cancel(instance);
        const watch = watchPid(row.pid);
        instance.running = { pid: row.pid, exited: watch.exited, adopted: true, unwatch: watch.unwatch };
        set(instance, 'running', null);
        void watch.exited.then(() => {
          if (instance.generation === generation) exited(instance);
        });
        if (row.stopRequested) await stopInstance(instance);
      }
    },

    uses: (dir) =>
      [...instances.values()].some(
        (instance) => instance.running !== null && isInside(dir, instance.ctx.bin),
      ),

    close() {
      for (const instance of instances.values()) {
        cancel(instance);
        instance.running?.unwatch?.();
      }
      for (const timer of telling.values()) clearTimeout(timer);
      telling.clear();
      if (!settings()['sites.stopOnQuit']) return;
      // Only what this session started: an instance re-adopted from the last core keeps running.
      for (const instance of instances.values()) {
        const running = instance.running;
        if (running === null || running.adopted) continue;
        const stop = instance.kind.stop(instance.ctx);
        if (stop !== null) deps.detached(stop, { cwd: instance.ctx.dir, env: envOf(instance.kind) });
        else deps.stopTree(running.pid, KILL_GRACE_MS);
      }
    },
  };
}
