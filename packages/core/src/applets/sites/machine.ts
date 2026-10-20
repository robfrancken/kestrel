import type { ProcessState, SiteProcessRuntime, SiteState } from '@suite/contracts';

// Local sites design §5.3 and §5.4: the process state machine, as pure functions the supervisor applies. A process
// goes stopped → starting → running; on an exit while it should run it restarts after 1 s, 2 s, 4 s … (at most 30 s),
// until five exits within 2 minutes leave it crashed with crashLoop; Stop takes it through stopping to stopped.

export type ProcessEvent = 'start' | 'ready' | 'exit' | 'giveUp' | 'stop' | 'stopped';

/** A process that hasn't run under this core. */
export const stoppedRuntime = (logPath: string): SiteProcessRuntime => ({
  state: 'stopped',
  pid: null,
  port: null,
  since: null,
  restarts: 0,
  exitCode: null,
  problem: null,
  logPath,
});

export const CRASH_LOOP_EXITS = 5;
export const CRASH_LOOP_WINDOW_MS = 2 * 60 * 1000;
const FIRST_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30_000;

/** What a process's state becomes on an event; the same state when the event doesn't apply to it. */
export function transition(state: ProcessState, event: ProcessEvent): ProcessState {
  switch (event) {
    case 'start':
      return state === 'stopped' || state === 'crashed' || state === 'restarting' ? 'starting' : state;
    case 'ready':
      return state === 'starting' ? 'running' : state;
    case 'exit':
      if (state === 'starting' || state === 'running') return 'restarting';
      return state === 'stopping' ? 'stopped' : state;
    case 'giveUp':
      return state === 'starting' || state === 'running' || state === 'restarting' ? 'crashed' : state;
    case 'stop':
      if (state === 'starting' || state === 'running') return 'stopping';
      return state === 'restarting' || state === 'crashed' ? 'stopped' : state;
    case 'stopped':
      return 'stopped';
  }
}

export type ExitOutcome = { kind: 'restart'; delayMs: number } | { kind: 'crashed'; crashLoop: boolean };

/**
 * After an exit of a process that should run: `recent` is the exits within the last 2 minutes, this one included.
 * Without autoRestart it stays crashed; the fifth recent exit is a crash loop; otherwise it restarts after a backoff
 * that doubles with each recent exit.
 */
export function afterExit(
  exits: readonly number[],
  now: number,
  autoRestart: boolean,
): { recent: number[]; outcome: ExitOutcome } {
  const recent = [...exits.filter((at) => now - at < CRASH_LOOP_WINDOW_MS), now];
  if (!autoRestart) return { recent, outcome: { kind: 'crashed', crashLoop: false } };
  if (recent.length >= CRASH_LOOP_EXITS) return { recent, outcome: { kind: 'crashed', crashLoop: true } };
  const delayMs = Math.min(MAX_BACKOFF_MS, FIRST_BACKOFF_MS * 2 ** (recent.length - 1));
  return { recent, outcome: { kind: 'restart', delayMs } };
}

/** A site's state: its enabled processes' common state, or partial (§5.4). A disabled process counts while it runs. */
export function siteState(processes: readonly { enabled: boolean; state: ProcessState }[]): SiteState {
  const states = new Set(processes.filter((p) => p.enabled || p.state !== 'stopped').map((p) => p.state));
  if (states.size === 0) return 'stopped';
  return states.size === 1 ? [...states][0]! : 'partial';
}
