import type { MonitorCheckKind } from '@suite/contracts';

// Monitor applet design §4.3: when each watched Server's checks run.
// - Cadence: the cycle every monitor.focusedSeconds while a window shows the Server, else every
//   monitor.backgroundMinutes; logs every 5 s while a window follows them; updates and discovery every 30 min shown,
//   6 h otherwise; access and the scan (Phase 2) daily. A window showing the Server brings its cycle forward.
// - No overlap: a Server runs one check at a time; the kinds due together run as one, in order.
// - Concurrency: at most monitor.concurrency Servers check at once in the background; a shown Server goes first and
//   isn't counted.
// - Jitter ±10% of the interval; after n failures in a row, min(interval × 2ⁿ, 60 min) ±20%.
// - A check that would prompt, or a changed host key, stops background checks until a window shows the Server or asks
//   to check it.
// - Sleep and resume: a timer more than three background intervals late counts as a resume; each Server gets one
//   cycle, spread over 60 s, and the time asleep is reported as a gap.

export type CheckKind = MonitorCheckKind | 'logs';
/**
 * In the order they run when due together: access first (what the others may read), then the cycle; a scan (Phase 2)
 * after them, over the same session.
 */
export const CHECK_ORDER: readonly CheckKind[] = ['access', 'discovery', 'updates', 'cycle', 'logs', 'scan'];
export type CheckOutcome = 'ok' | 'failed' | 'stopped';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const LOGS_MS = 5 * SECOND;
const BACKOFF_MAX_MS = HOUR;
const RESUME_SPREAD_MS = MINUTE;

export interface SchedulerDeps {
  now: () => number;
  random: () => number;
  settings: () => { focusedSeconds: number; backgroundMinutes: number; concurrency: number };
  /** Runs the kinds for the Server, in CHECK_ORDER. `shown`: a window shows the Server (it may prompt). */
  run: (serverId: string, kinds: CheckKind[], shown: boolean, signal: AbortSignal) => Promise<CheckOutcome>;
  /** The core was asleep from `from` to `to` (epoch ms). */
  resumed: (from: number, to: number) => void;
}

export interface Scheduler {
  /** Starts checking a Server: every kind soon, spread by the jitter. */
  add(serverId: string): void;
  /** Stops a Server's checks, aborting one that runs. */
  remove(serverId: string): void;
  /** A window shows the Server (counted: several windows may). */
  focus(serverId: string, on: boolean): void;
  /** A window follows its logs live (counted). */
  live(serverId: string, on: boolean): void;
  /** Check now (or the first check of a Watch): the kinds run as soon as the Server is free, stopped or not. */
  runNow(serverId: string, kinds?: readonly CheckKind[]): void;
  /** Whether background checks are stopped for the Server until a window acts. */
  stopped(serverId: string): boolean;
  close(): void;
}

interface Slot {
  due: Map<CheckKind, number>;
  last: Map<CheckKind, number>;
  failures: Map<CheckKind, number>;
  /** Asked by a window: run even while stopped, before the others. */
  urgent: Set<CheckKind>;
  focus: number;
  live: number;
  stopped: boolean;
  running: AbortController | null;
}

export function createScheduler(deps: SchedulerDeps): Scheduler {
  const slots = new Map<string, Slot>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let expected = 0;
  let closed = false;

  const shown = (slot: Slot): boolean => slot.focus > 0;
  const interval = (kind: CheckKind, slot: Slot): number | null => {
    const { focusedSeconds, backgroundMinutes } = deps.settings();
    switch (kind) {
      case 'cycle':
        return shown(slot) ? focusedSeconds * SECOND : backgroundMinutes * MINUTE;
      case 'logs':
        return slot.live > 0 ? LOGS_MS : null;
      case 'updates':
      case 'discovery':
        return shown(slot) ? 30 * MINUTE : 6 * HOUR;
      case 'access':
        return 24 * HOUR;
      // Phase 2's scan (MON-23): daily, and when asked; the service skips one that comes early after a restart.
      case 'scan':
        return 24 * HOUR;
    }
  };
  const jitter = (ms: number, spread: number): number => ms * (1 + (deps.random() * 2 - 1) * spread);

  function schedule(slot: Slot, kind: CheckKind, outcome: CheckOutcome): void {
    const every = interval(kind, slot);
    if (every === null) {
      slot.due.delete(kind);
      return;
    }
    const failures = outcome === 'failed' ? (slot.failures.get(kind) ?? 0) + 1 : 0;
    slot.failures.set(kind, failures);
    const wait =
      failures === 0 ? jitter(every, 0.1) : jitter(Math.min(every * 2 ** failures, BACKOFF_MAX_MS), 0.2);
    slot.due.set(kind, deps.now() + wait);
  }

  function arm(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (closed) return;
    let next = Infinity;
    for (const slot of slots.values()) {
      if (slot.running) continue;
      for (const [kind, at] of slot.due)
        if (!slot.stopped || slot.urgent.has(kind) || shown(slot)) next = Math.min(next, at);
    }
    if (next === Infinity) return;
    const wait = Math.max(0, next - deps.now());
    expected = deps.now() + wait;
    timer = setTimeout(pump, wait);
    timer.unref?.();
  }

  function pump(): void {
    timer = null;
    const now = deps.now();
    const late = now - expected;
    if (late > 3 * deps.settings().backgroundMinutes * MINUTE) {
      deps.resumed(expected, now);
      for (const slot of slots.values()) slot.due.set('cycle', now + deps.random() * RESUME_SPREAD_MS);
      arm();
      return;
    }
    const ready = [...slots.entries()]
      .filter(([, slot]) => slot.running === null)
      .map(([serverId, slot]) => ({
        serverId,
        slot,
        kinds: CHECK_ORDER.filter((kind) => {
          const at = slot.due.get(kind);
          if (at === undefined || at > now) return false;
          return !slot.stopped || slot.urgent.has(kind) || shown(slot);
        }),
      }))
      .filter((job) => job.kinds.length > 0)
      .sort(
        (a, b) =>
          Number(shown(b.slot) || b.slot.urgent.size > 0) - Number(shown(a.slot) || a.slot.urgent.size > 0),
      );
    let background = [...slots.values()].filter((slot) => slot.running && !shown(slot)).length;
    for (const job of ready) {
      const front = shown(job.slot) || job.kinds.some((kind) => job.slot.urgent.has(kind));
      if (!front) {
        if (background >= deps.settings().concurrency) continue;
        background += 1;
      }
      start(job.serverId, job.slot, job.kinds);
    }
    arm();
  }

  function start(serverId: string, slot: Slot, kinds: CheckKind[]): void {
    const controller = new AbortController();
    slot.running = controller;
    const asked = kinds.some((kind) => slot.urgent.has(kind));
    for (const kind of kinds) {
      slot.due.delete(kind);
      slot.urgent.delete(kind);
    }
    void deps
      .run(serverId, kinds, shown(slot) || asked, controller.signal)
      .catch((): CheckOutcome => 'failed')
      .then((outcome) => {
        if (slots.get(serverId) !== slot) return;
        slot.running = null;
        if (outcome === 'stopped') slot.stopped = true;
        else if (outcome === 'ok') slot.stopped = false;
        for (const kind of kinds) {
          slot.last.set(kind, deps.now());
          if (!slot.urgent.has(kind)) schedule(slot, kind, outcome);
        }
        arm();
      });
  }

  const slotOf = (serverId: string): Slot | undefined => slots.get(serverId);

  return {
    add(serverId) {
      if (slots.has(serverId)) return;
      const slot: Slot = {
        due: new Map(),
        last: new Map(),
        failures: new Map(),
        urgent: new Set(),
        focus: 0,
        live: 0,
        stopped: false,
        running: null,
      };
      slots.set(serverId, slot);
      const now = deps.now();
      for (const kind of CHECK_ORDER) {
        const every = interval(kind, slot);
        if (every !== null) slot.due.set(kind, now + deps.random() * every * 0.1);
      }
      arm();
    },
    remove(serverId) {
      const slot = slots.get(serverId);
      slots.delete(serverId);
      slot?.running?.abort();
      arm();
    },
    focus(serverId, on) {
      const slot = slotOf(serverId);
      if (!slot) return;
      slot.focus = Math.max(0, slot.focus + (on ? 1 : -1));
      const now = deps.now();
      if (on && slot.focus === 1) {
        // Shown: the cycle now, and the slower checks as soon as the shown cadence says they're due.
        slot.due.set('cycle', now);
        for (const kind of ['updates', 'discovery'] as const) {
          const last = slot.last.get(kind);
          const every = interval(kind, slot) ?? 0;
          const at = slot.due.get(kind);
          if (last !== undefined && at !== undefined) slot.due.set(kind, Math.min(at, last + every));
        }
      } else if (!on && slot.focus === 0) {
        // Hidden again: the background cadence, from when each last ran.
        for (const kind of ['cycle', 'updates', 'discovery'] as const) {
          const every = interval(kind, slot);
          if (every !== null && slot.due.has(kind))
            slot.due.set(kind, (slot.last.get(kind) ?? now) + jitter(every, 0.1));
        }
      }
      arm();
    },
    live(serverId, on) {
      const slot = slotOf(serverId);
      if (!slot) return;
      slot.live = Math.max(0, slot.live + (on ? 1 : -1));
      if (slot.live > 0 && !slot.due.has('logs')) slot.due.set('logs', deps.now());
      if (slot.live === 0) slot.due.delete('logs');
      arm();
    },
    runNow(serverId, kinds = ['access', 'discovery', 'updates', 'cycle']) {
      const slot = slotOf(serverId);
      if (!slot) return;
      const now = deps.now();
      for (const kind of kinds) {
        slot.urgent.add(kind);
        slot.due.set(kind, now);
      }
      arm();
    },
    stopped: (serverId) => slotOf(serverId)?.stopped ?? false,
    close() {
      closed = true;
      if (timer !== null) clearTimeout(timer);
      for (const slot of slots.values()) slot.running?.abort();
      slots.clear();
    },
  };
}
