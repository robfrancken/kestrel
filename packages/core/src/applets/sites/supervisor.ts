import { lstat, rm } from 'node:fs/promises';
import path from 'node:path';

import {
  isSuiteError,
  SITE_PROBLEMS,
  suiteError,
  TASK_PROCESS_PREFIX,
  type SiteProblem,
  type SiteProcessRuntime,
} from '@suite/contracts';

import type { AppStore, SiteProcessRow } from '#core/store/types';
import { commandFor, fillArgv, fillEnv, type Command } from './argv';
import { sameProcess, type ProcessIdentity } from '#core/jobs/identity';
import type { SiteLogs } from './logs';
import { afterExit, stoppedRuntime, transition, type ProcessEvent } from './machine';
import { freePort, PORT_RANGE, type PortProbe } from './ports';

// Local sites design §5 (SITES-3, SITES-5): one supervisor per core runs every site's processes. It applies the pure
// state machine (machine.ts) and does the effects: ports, the start marker, spawn (own process group, output to the
// log file), readiness on the port, restarts with backoff, Stop (SIGTERM to the group, SIGKILL after 3 s; taskkill on
// Windows), the `public/hot` rule, quitting, and re-adopting what the last core left running. A process's trouble is
// its runtime's `problem`, told through `changed` (at most 4 times a second per site), never a rejected request. A fix
// task (`task-*`, §10.4) runs once: its exit leaves it stopped with its exit code, and it is never restarted.

/** How one process runs, rebuilt from the site's record and folder at every spawn. */
export interface LaunchPlan {
  /** `{php}` and `{pm}` filled; `{port}` left for the port this start gets. */
  argv: string[];
  /** The child's environment: childEnv with the runtimes first on PATH. */
  baseEnv: NodeJS.ProcessEnv;
  /** The process's own variables, `{port}` left in them. */
  env: Record<string, string>;
  cwd: string;
  preferredPort: number | null;
  readiness: 'port' | 'spawned';
  readyWithinMs: number;
  /** For the start marker, e.g. "PHP 8.4.3". */
  runtime: string | null;
}

export interface SpawnedProcess {
  pid: number;
  /** The exit code; null after a signal, or for a process this core didn't spawn. */
  exited: Promise<number | null>;
}

export interface SupervisorDeps {
  store: Pick<AppStore, 'siteProcesses' | 'settings' | 'sites'>;
  logs: Pick<SiteLogs, 'open' | 'note' | 'track' | 'poke' | 'pathOf'>;
  plan(siteId: string, key: string): Promise<LaunchPlan>;
  /** Resolves once spawned; rejects when the program can't be started. */
  spawn(
    command: Command,
    options: { cwd: string; env: NodeJS.ProcessEnv; output: number },
  ): Promise<SpawnedProcess>;
  /** Stops a process group: SIGTERM, then SIGKILL after `graceMs`; on Windows taskkill /T /F. */
  stopTree(pid: number, graceMs: number): void;
  isAlive(pid: number): boolean;
  probe: PortProbe;
  /** Whether something accepts connections on the loopback port. */
  answers(port: number): Promise<boolean>;
  identity(pid: number): Promise<ProcessIdentity | null>;
  /** `identity`, read before it returns: the core is closing and will await nothing. */
  identityNow(pid: number): ProcessIdentity | null;
  /** A site's runtime changed. */
  changed(siteId: string): void;
  /** A process kept crashing and its restarts stopped. */
  crashLoop(siteId: string, key: string): void;
  platform: NodeJS.Platform;
}

export interface Supervisor {
  /** Starts these processes (not those already running); resolves once each one is spawned. */
  start(siteId: string, keys: readonly string[]): Promise<void>;
  /** Stops these processes, or all of the site's; resolves once they are stopped. */
  stop(siteId: string, keys?: readonly string[]): Promise<void>;
  /** The process's runtime; null when it hasn't run under this core. */
  runtime(siteId: string, key: string): SiteProcessRuntime | null;
  /** The keys of the site's processes and tasks that ran under this core. */
  keys(siteId: string): string[];
  /** Stops the site's processes and forgets them. */
  forget(siteId: string): Promise<void>;
  /** Start-up (§5.3): re-adopts what the last core left running, and stops what an unfinished quit asked to stop. */
  adopt(): Promise<void>;
  /**
   * The core is closing (§5.3): with sites.stopOnQuit every row is marked stopRequested and every site is asked to
   * stop, a re-adopted process only while it is still that process; else they keep running.
   */
  close(): void;
}

const READY_POLL_MS = 250;
/** After the readiness time is up the process gets notReady and stays running; it is still checked, less often. */
const SLOW_READY_POLL_MS = 2000;
/** Liveness of a re-adopted process: its exit can't be awaited, only polled. */
const ADOPTED_POLL_MS = 2000;
const STOPPING_POLL_MS = 100;
/** Every 15th liveness poll (30 s) a re-adopted pid's identity is read again: a recycled pid counts as an exit. */
const IDENTITY_POLLS = 15;
export const STOP_GRACE_MS = 3000;
/** How long Stop waits for an exit after the group's SIGKILL. */
const STOP_WAIT_MS = STOP_GRACE_MS + 2000;
/** A `spawned` process's program is read once it had a moment to exec what it runs (`npm` → `node`). */
const IDENTITY_DELAY_MS = 1000;
const STATE_GAP_MS = 250;

/** How a re-adopted process is watched: its exit can't be awaited, only polled (watchPid). */
interface PidWatch {
  exited: Promise<null>;
  /** It is being stopped: poll quicker. */
  hurry: () => void;
  unwatch: () => void;
}

interface Running {
  pid: number;
  exited: Promise<number | null>;
  startedAt: number;
  row: SiteProcessRow;
  /** Set for a process the last core started and this one re-adopted. */
  watch?: PidWatch;
}

interface Slot {
  siteId: string;
  key: string;
  runtime: SiteProcessRuntime;
  /** Recent exits while it should run (machine.ts afterExit). */
  exits: number[];
  running: Running | null;
  /** Each launch and each stop starts a generation: timers and exits of an older one are ignored. */
  generation: number;
  timers: Set<NodeJS.Timeout>;
  stopping: Promise<void> | null;
}

const problemOf = (error: unknown): SiteProblem | null => {
  const reason = isSuiteError(error) ? (error.data as { reason?: unknown } | undefined)?.reason : undefined;
  return (SITE_PROBLEMS as readonly unknown[]).includes(reason) ? (reason as SiteProblem) : null;
};

const clock = (date: Date): string => date.toTimeString().slice(0, 8);

/** A fix task's key (§10.4): its slot runs once. */
export const isTaskKey = (key: string): boolean => key.startsWith(TASK_PROCESS_PREFIX);

/** The line each start writes to the log (§5.2): "— started 14:03:11 · PHP 8.4.3 · port 8201 —". */
function marker(at: Date, plan: LaunchPlan, port: number | null): string {
  const moved = port !== null && port !== plan.preferredPort ? ` (${plan.preferredPort} was busy)` : '';
  const facts = [`started ${clock(at)}`, plan.runtime, port === null ? null : `port ${port}${moved}`];
  return `— ${facts.filter((fact) => fact !== null).join(' · ')} —`;
}

/** Resolves with `promise`, or with undefined after `ms`. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    void promise.then((value) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}

export function createSupervisor(deps: SupervisorDeps): Supervisor {
  const slots = new Map<string, Slot>();
  const watchers = new Set<NodeJS.Timeout>();
  const told = new Map<string, number>();
  const telling = new Map<string, NodeJS.Timeout>();
  let portQueue: Promise<unknown> = Promise.resolve();

  const settings = () => deps.store.settings.get();

  function tell(siteId: string): void {
    if (telling.has(siteId)) return;
    const wait = (told.get(siteId) ?? 0) + STATE_GAP_MS - Date.now();
    const now = (): void => {
      telling.delete(siteId);
      told.set(siteId, Date.now());
      deps.changed(siteId);
    };
    if (wait <= 0) now();
    else telling.set(siteId, setTimeout(now, wait));
  }

  function slotOf(siteId: string, key: string): Slot {
    const id = `${siteId}/${key}`;
    let slot = slots.get(id);
    if (!slot) {
      slot = {
        siteId,
        key,
        runtime: stoppedRuntime(deps.logs.pathOf(siteId, key)),
        exits: [],
        running: null,
        generation: 0,
        timers: new Set(),
        stopping: null,
      };
      slots.set(id, slot);
    }
    return slot;
  }

  const siteSlots = (siteId: string) => [...slots.values()].filter((slot) => slot.siteId === siteId);

  function set(slot: Slot, patch: Partial<SiteProcessRuntime>): void {
    const changes = patch.state !== undefined && patch.state !== slot.runtime.state;
    Object.assign(slot.runtime, patch, changes ? { since: new Date().toISOString() } : {});
    tell(slot.siteId);
  }

  /** Applies a machine event, with the fields that change with it. */
  const move = (slot: Slot, event: ProcessEvent, patch: Partial<SiteProcessRuntime> = {}) =>
    set(slot, { ...patch, state: transition(slot.runtime.state, event) });

  /** Runs `run` after `ms`, unless a launch or stop has started a new generation by then. */
  function later(slot: Slot, ms: number, run: () => void): void {
    const generation = slot.generation;
    const timer = setTimeout(() => {
      slot.timers.delete(timer);
      if (slot.generation === generation) run();
    }, ms);
    slot.timers.add(timer);
  }

  /** Ends the slot's generation: its timers stop, and its process's exit is no longer handled by `exited`. */
  function cancel(slot: Slot): number {
    for (const timer of slot.timers) clearTimeout(timer);
    slot.timers.clear();
    return ++slot.generation;
  }

  /** A port for the slot, given out one at a time so two starts never get the same one. */
  function allocate(slot: Slot, preferred: number, current: () => boolean): Promise<number | null> {
    const run = portQueue.then(async () => {
      const taken = new Set(
        [...slots.values()]
          .filter((other) => other !== slot && other.runtime.port !== null)
          .map((other) => other.runtime.port!),
      );
      const port = await freePort(preferred, settings()['sites.basePort'], taken, deps.probe);
      // Held from now on, before the next allocation looks; a launch stopped meanwhile holds nothing.
      if (current()) slot.runtime.port = port;
      return port;
    });
    portQueue = run.catch(() => undefined);
    return run;
  }

  /** Laravel's Vite plugin leaves `public/hot` after a forced exit: it goes only if it is that process's (§3.1). */
  async function removeHotFile(slot: Slot, startedAt: number): Promise<void> {
    const root = slot.key === 'vite' ? deps.store.sites.get(slot.siteId)?.rootPath : undefined;
    if (root === undefined) return;
    const folder = path.join(root, 'public');
    const file = path.join(folder, 'hot');
    try {
      // Never through a link: `public` must be the project's own folder, and `hot` a file in it.
      if (!(await lstat(folder)).isDirectory()) return;
      const hot = await lstat(file);
      if (hot.isFile() && hot.mtimeMs > startedAt) await rm(file, { force: true });
    } catch {
      // Not there: nothing to do.
    }
  }

  /** What every exit does, whatever comes next. */
  async function finish(slot: Slot, running: Running): Promise<void> {
    deps.store.siteProcesses.remove(slot.siteId, slot.key);
    deps.logs.track(slot.siteId, slot.key, false);
    await deps.logs.poke(slot.siteId, slot.key, { flush: true });
    await removeHotFile(slot, running.startedAt);
  }

  async function recordIdentity(slot: Slot): Promise<void> {
    const running = slot.running;
    if (running === null) return;
    const identity = await deps.identity(running.pid);
    if (identity === null || slot.running !== running) return;
    // The start time as the OS reports it, so the next core compares like with like.
    running.row = { ...running.row, program: identity.program, startedAt: identity.startedAt.toISOString() };
    deps.store.siteProcesses.put(running.row);
  }

  function awaitReady(slot: Slot, port: number, withinMs: number): void {
    const deadline = Date.now() + withinMs;
    const check = async (): Promise<void> => {
      const generation = slot.generation;
      const up = await deps.answers(port);
      if (slot.generation !== generation || slot.running === null) return;
      if (up) {
        move(slot, 'ready', { problem: null });
        void recordIdentity(slot);
        return;
      }
      const late = Date.now() >= deadline;
      if (late && slot.runtime.problem !== 'notReady') set(slot, { problem: 'notReady' });
      later(slot, late ? SLOW_READY_POLL_MS : READY_POLL_MS, () => void check());
    };
    later(slot, READY_POLL_MS, () => void check());
  }

  /** An exit of a process that should run: restart after a backoff, or give up (§5.3). */
  async function exited(slot: Slot, code: number | null): Promise<void> {
    const running = slot.running;
    slot.running = null;
    if (running !== null) await finish(slot, running);
    if (isTaskKey(slot.key)) {
      move(slot, 'stopped', { pid: null, port: null, exitCode: code, problem: null });
      return;
    }
    const { recent, outcome } = afterExit(slot.exits, Date.now(), settings()['sites.autoRestart']);
    slot.exits = recent;
    if (outcome.kind === 'restart') {
      move(slot, 'exit', { pid: null, port: null, exitCode: code, restarts: slot.runtime.restarts + 1 });
      later(slot, outcome.delayMs, () => void relaunch(slot));
      return;
    }
    move(slot, 'giveUp', {
      pid: null,
      port: null,
      exitCode: code,
      problem: outcome.crashLoop ? 'crashLoop' : null,
    });
    if (outcome.crashLoop) deps.crashLoop(slot.siteId, slot.key);
  }

  /** Spawns the slot's process: a port, the start marker, the spawn, then readiness. Rejects before the spawn. */
  async function launch(slot: Slot): Promise<void> {
    const generation = cancel(slot);
    const current = () => slot.generation === generation;
    move(slot, 'start', { pid: null, port: null, exitCode: null, problem: null });
    const plan = await deps.plan(slot.siteId, slot.key);
    if (!current()) return;
    let port: number | null = null;
    if (plan.preferredPort !== null) {
      port = await allocate(slot, plan.preferredPort, current);
      if (!current()) return;
      if (port === null) {
        const last = Math.min(settings()['sites.basePort'] + PORT_RANGE - 1, 65_535);
        move(slot, 'giveUp', { port: null, problem: 'portInUse' });
        await deps.logs.note(slot.siteId, slot.key, `No free port from ${plan.preferredPort} to ${last}`);
        return;
      }
    }
    const at = new Date();
    await deps.logs.note(slot.siteId, slot.key, marker(at, plan, port));
    const [program = '', ...args] = fillArgv(plan.argv, port === null ? {} : { port });
    const output = await deps.logs.open(slot.siteId, slot.key);
    let child: SpawnedProcess;
    try {
      child = await deps.spawn(commandFor(program, args, deps.platform), {
        cwd: plan.cwd,
        env: { ...plan.baseEnv, ...fillEnv(plan.env, port) },
        output: output.fd,
      });
    } catch (error) {
      if (isSuiteError(error)) throw error;
      await deps.logs.note(slot.siteId, slot.key, `Could not start ${path.basename(program)}`);
      throw suiteError('IO_ERROR', `The ${slot.key} process could not be started`, {
        data: { reason: 'spawnFailed' },
        hint: 'Check that its program is installed and runs.',
      });
    } finally {
      await output.close();
    }
    if (!current()) {
      deps.stopTree(child.pid, STOP_GRACE_MS);
      return;
    }
    const row: SiteProcessRow = {
      siteId: slot.siteId,
      processKey: slot.key,
      pid: child.pid,
      startedAt: at.toISOString(),
      program: '',
      port,
      logPath: deps.logs.pathOf(slot.siteId, slot.key),
      stopRequested: false,
    };
    deps.store.siteProcesses.put(row);
    slot.running = { pid: child.pid, exited: child.exited, startedAt: at.getTime(), row };
    deps.logs.track(slot.siteId, slot.key, true);
    set(slot, { pid: child.pid, port });
    void child.exited.then((code) => {
      if (current()) void exited(slot, code);
    });
    if (plan.readiness === 'port' && port !== null) awaitReady(slot, port, plan.readyWithinMs);
    else {
      move(slot, 'ready');
      later(slot, IDENTITY_DELAY_MS, () => void recordIdentity(slot));
    }
  }

  /** A restart after a crash: what stops it shows as the process's problem, never as an error. */
  async function relaunch(slot: Slot): Promise<void> {
    try {
      await launch(slot);
    } catch (error) {
      move(slot, 'giveUp', { pid: null, port: null, problem: problemOf(error) });
    }
  }

  function stopSlot(slot: Slot): Promise<void> {
    if (slot.stopping) return slot.stopping;
    cancel(slot);
    const running = slot.running;
    if (running === null) {
      // Restarting, crashed, or a launch still before its spawn (which its generation now stops).
      if (slot.runtime.state !== 'stopped') move(slot, 'stopped', { pid: null, port: null, problem: null });
      return Promise.resolve();
    }
    move(slot, 'stop');
    slot.stopping = (async () => {
      // A process the last core started is killed only while it still is that process (§5.3).
      if (running.watch && !sameProcess(running.row, await deps.identity(running.pid))) {
        running.watch.unwatch();
        slot.running = null;
        deps.store.siteProcesses.remove(slot.siteId, slot.key);
        deps.logs.track(slot.siteId, slot.key, false);
        move(slot, 'stopped', { pid: null, port: null, problem: null });
        return;
      }
      deps.stopTree(running.pid, STOP_GRACE_MS);
      running.watch?.hurry();
      const code = await within(running.exited, STOP_WAIT_MS);
      slot.running = null;
      await finish(slot, running);
      move(slot, 'stopped', { pid: null, port: null, problem: null, exitCode: code ?? null });
    })().finally(() => {
      slot.stopping = null;
    });
    return slot.stopping;
  }

  /**
   * A process this core didn't spawn: it exits, for this core, when its pid is gone or (read every 30 s) belongs to
   * another process now.
   */
  function watchPid(row: SiteProcessRow): PidWatch {
    let interval = ADOPTED_POLL_MS;
    let polls = 0;
    let done = false;
    let timer: NodeJS.Timeout | undefined;
    let check = (): void => undefined;
    const stopTimer = () => {
      clearTimeout(timer);
      if (timer) watchers.delete(timer);
    };
    const schedule = () => {
      timer = setTimeout(check, interval);
      watchers.add(timer);
    };
    const exited = new Promise<null>((resolve) => {
      const gone = () => {
        done = true;
        stopTimer();
        resolve(null);
      };
      check = () => {
        stopTimer();
        if (done) return;
        if (!deps.isAlive(row.pid)) return gone();
        if ((polls += 1) % IDENTITY_POLLS === 0)
          void deps.identity(row.pid).then((live) => {
            if (!done && !sameProcess(row, live)) gone();
          });
        schedule();
      };
      schedule();
    });
    return {
      exited,
      hurry: () => {
        interval = STOPPING_POLL_MS;
        check();
      },
      unwatch: () => {
        done = true;
        stopTimer();
      },
    };
  }

  async function adoptRow(row: SiteProcessRow): Promise<void> {
    if (!sameProcess(row, await deps.identity(row.pid))) {
      // Someone else's process now, or gone: the row goes, and nothing is killed.
      deps.store.siteProcesses.remove(row.siteId, row.processKey);
      return;
    }
    const slot = slotOf(row.siteId, row.processKey);
    const watch = watchPid(row);
    slot.running = { pid: row.pid, exited: watch.exited, startedAt: Date.parse(row.startedAt), row, watch };
    if (row.stopRequested) {
      await stopSlot(slot);
      return;
    }
    const generation = cancel(slot);
    deps.logs.track(row.siteId, row.processKey, true);
    set(slot, { state: 'running', pid: row.pid, port: row.port, problem: null });
    slot.runtime.since = row.startedAt;
    await deps.logs.note(row.siteId, row.processKey, '— still running from the last session —');
    void watch.exited.then((code) => {
      if (slot.generation === generation) void exited(slot, code);
    });
  }

  return {
    async start(siteId, keys) {
      await Promise.all(
        keys.map(async (key) => {
          const slot = slotOf(siteId, key);
          if (slot.stopping) await slot.stopping;
          // Running, or a launch under way.
          if (slot.running !== null || slot.runtime.state === 'starting') return;
          slot.exits = [];
          slot.runtime.restarts = 0;
          try {
            await launch(slot);
          } catch (error) {
            // A start that fails before its process runs leaves it stopped, with the reason as its problem.
            if (slot.running === null)
              move(slot, 'stopped', { pid: null, port: null, problem: problemOf(error) });
            throw error;
          }
        }),
      );
    },

    async stop(siteId, keys) {
      const targets = keys === undefined ? siteSlots(siteId) : keys.map((key) => slotOf(siteId, key));
      await Promise.all(targets.map(stopSlot));
    },

    runtime(siteId, key) {
      const slot = slots.get(`${siteId}/${key}`);
      return slot ? { ...slot.runtime } : null;
    },

    keys: (siteId) => siteSlots(siteId).map((slot) => slot.key),

    async forget(siteId) {
      await Promise.all(siteSlots(siteId).map(stopSlot));
      for (const slot of siteSlots(siteId)) slots.delete(`${siteId}/${slot.key}`);
      clearTimeout(telling.get(siteId));
      telling.delete(siteId);
      told.delete(siteId);
    },

    async adopt() {
      for (const row of deps.store.siteProcesses.list()) await adoptRow(row);
    },

    close() {
      for (const slot of slots.values()) cancel(slot);
      for (const timer of [...watchers, ...telling.values()]) clearTimeout(timer);
      watchers.clear();
      telling.clear();
      if (!settings()['sites.stopOnQuit']) return;
      deps.store.siteProcesses.requestStopAll();
      // A re-adopted process (one the last core started) is stopped only while it is still that process, read now:
      // the core exits right after this. One that can't be read stays stopRequested, for the next core to stop.
      for (const slot of slots.values()) {
        const running = slot.running;
        if (running === null) continue;
        if (running.watch && !sameProcess(running.row, deps.identityNow(running.pid))) continue;
        deps.stopTree(running.pid, STOP_GRACE_MS);
      }
    },
  };
}
