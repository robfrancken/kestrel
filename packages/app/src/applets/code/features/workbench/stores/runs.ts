import {
  runLevel,
  toSuiteError,
  type CodeRecordedLevel,
  type CodeRunEvent,
  type CodeRunRecord,
  type CodeValueNode,
  type CodeWrite,
  type CoreMethods,
  type EventPayload,
  type SuiteError,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { markRaw, shallowReactive } from 'vue';

import { errorText } from '#app/shared/error-text';
import type { FeatureContext } from '#app/shell/types';
import { workbench } from '../composables/context';
import type { TargetChoice } from './targets';

// Run-code design §3.4: runs and their events. Events arrive routed by runId; a tab shows only its current run, so a
// newer run in the same tab hides what an older one still sends. Query-lens design §5.1 and §5.5: a run has a level,
// and an Apply reruns a reviewed Dry run from the core's record, its events landing in the same tab. §6.1: the core
// keeps the run history (stores/history.ts); storedRun() shows a stored run as these views show a live one.

export type CodeRunParams = CoreMethods['code.run']['params'];

export type FinishedRun = EventPayload<'code.run.finished'>;
export type QueryEvent = Extract<CodeRunEvent, { type: 'query' }>;
export type ExceptionEvent = Extract<CodeRunEvent, { type: 'exception' }>;
export type StatusEvent = Extract<CodeRunEvent, { type: 'status' }>;

/** What the output tabs show, folded from the events as they arrive. */
export interface RunOutput {
  result: CodeValueNode | null;
  dumps: CodeValueNode[];
  /** Echoed text, consecutive chunks of one stream merged. */
  output: { stream: 'stdout' | 'stderr'; text: string }[];
  queries: QueryEvent[];
  exception: ExceptionEvent | null;
  /** Every status but `started` and `complete`. */
  statuses: StatusEvent[];
  /** From the `started` status. */
  php: string | null;
  rolledBack: boolean;
  /** The `applied` status: an Apply committed. */
  applied: boolean;
  /** The writes summary of a Dry run, Apply or Write run; null until it arrives. */
  writes: readonly CodeWrite[] | null;
}

export interface RunRecord {
  runId: string;
  startedAt: number;
  /** As received; not reactive. */
  events: CodeRunEvent[];
  finished: FinishedRun | null;
  /** When code.run.finished arrived, for a Dry run's age. */
  finishedAt: number | null;
  target: TargetChoice;
  level: CodeRecordedLevel;
  /** An Apply's dry run, and the writes it made: what the Apply must match. */
  applyOf: string | null;
  expectWrites: readonly CodeWrite[] | null;
  /** The scratchpad's refKey, for its history. */
  scratchpad: string;
  output: RunOutput;
}

/**
 * Why code.run or code.apply started nothing, which the tab shows as its notice (UI-14: a problem to act on is the
 * page's notice, not a toast): the environment needs a dry run first, or the run failed to start, with why.
 */
export type RunRefusal = {
  /** Where the refused run was to happen. */
  target: TargetChoice;
} & ({ reason: 'previewRequired' } | { reason: 'failed'; text: string });

const EMPTY: RunOutput = Object.freeze({
  result: null,
  dumps: [],
  output: [],
  queries: [],
  exception: null,
  statuses: [],
  php: null,
  rolledBack: false,
  applied: false,
  writes: null,
});

/** The output with one more event; only the part the event touches is copied. */
export function foldEvent(output: RunOutput, event: CodeRunEvent): RunOutput {
  switch (event.type) {
    case 'result':
      return { ...output, result: markRaw(event.node) };
    case 'dump':
      return { ...output, dumps: [...output.dumps, markRaw(event.node)] };
    case 'query':
      return { ...output, queries: [...output.queries, event] };
    case 'exception':
      return { ...output, exception: markRaw(event) };
    case 'writes':
      return { ...output, writes: markRaw(event.items) };
    case 'output': {
      const last = output.output.at(-1);
      const chunks =
        last?.stream === event.stream
          ? [...output.output.slice(0, -1), { stream: last.stream, text: last.text + event.text }]
          : [...output.output, { stream: event.stream, text: event.text }];
      return { ...output, output: chunks };
    }
    case 'status':
      if (event.code === 'started') return { ...output, php: event.detail ?? null };
      if (event.code === 'complete') return output;
      return {
        ...output,
        statuses: [...output.statuses, event],
        rolledBack: output.rolledBack || event.code === 'rolledBack',
        applied: output.applied || event.code === 'applied',
      };
  }
}

/**
 * A stored run (code.history.get) as the output views show it: its events folded, its target from its Project
 * environment. A run in a folder or in no folder has none, so it counts as outside any Project.
 */
export function storedRun(stored: CodeRunRecord, scratchpad = ''): RunRecord {
  const startedAt = Date.parse(stored.startedAt);
  const events = markRaw([...stored.events]);
  return {
    runId: stored.runId,
    startedAt,
    events,
    finished: {
      runId: stored.runId,
      durationMs: stored.durationMs,
      php: stored.php === null ? null : { version: stored.php },
      outcome: stored.outcome,
      exitCode: stored.exitCode ?? null,
    },
    finishedAt: startedAt + stored.durationMs,
    target:
      stored.projectId !== null && stored.environment !== null
        ? { kind: 'environment', projectId: stored.projectId, environmentKey: stored.environment.key }
        : { kind: 'none' },
    level: stored.level,
    applyOf: stored.applyOf,
    expectWrites: null,
    scratchpad,
    output: foldEvents(events),
  };
}

/** What the output tabs show for a run's events, folded in one go (a stored run's). */
export const foldEvents = (events: readonly CodeRunEvent[]): RunOutput => events.reduce(foldEvent, EMPTY);

export interface RunMeta {
  /** The scratchpad's refKey. */
  scratchpad: string;
  target: TargetChoice;
}

export const useRunsStore = defineStore('code.runs', () => {
  /** Runs still going, by runId: where their events go. */
  const live = new Map<string, RunRecord>();
  /** Each tab's current run (the one it shows), by tab id. */
  const currents = shallowReactive(new Map<string, RunRecord>());
  /** Tabs waiting for code.run to answer (a confirmation can take a while). */
  const pending = shallowReactive(new Set<string>());
  /** Tabs whose last Run the core refused for a reason the tab explains, until the next run starts. */
  const refusals = shallowReactive(new Map<string, RunRefusal>());

  const current = (key: string): RunRecord | null => currents.get(key) ?? null;
  /** A run a tab shows or that is still going, by its id. */
  const find = (runId: string): RunRecord | null =>
    live.get(runId) ?? [...currents.values()].find((record) => record.runId === runId) ?? null;
  const starting = (key: string): boolean => pending.has(key);
  const running = (key: string): boolean => {
    const record = currents.get(key);
    return pending.has(key) || (record !== undefined && record.finished === null);
  };
  const refusal = (key: string): RunRefusal | null => refusals.get(key) ?? null;

  /**
   * Marks a tab as starting a run, at once: whatever is decided before `run` (the target, the level) takes a round
   * trip, and a second Run meanwhile must not start another. False when the tab is already running or starting.
   */
  function claim(key: string): boolean {
    if (running(key)) return false;
    pending.add(key);
    return true;
  }

  /** Lets go of a claim that didn't lead to a run. */
  function release(key: string): void {
    pending.delete(key);
  }

  /**
   * Waits for the core to start a run, then shows it in the tab. A cancelled confirmation leaves the tab as it was,
   * with an info toast; an environment that needs a dry run first leaves it idle with that refusal.
   */
  async function start(
    key: string,
    call: () => Promise<{ runId: string }>,
    init: Pick<RunRecord, 'target' | 'level' | 'applyOf' | 'expectWrites' | 'scratchpad'>,
  ): Promise<void> {
    pending.add(key);
    refusals.delete(key);
    let runId: string;
    try {
      ({ runId } = await call());
    } catch (error) {
      refused(key, toSuiteError(error), init);
      return;
    } finally {
      pending.delete(key);
    }
    const record: RunRecord = shallowReactive({
      runId,
      startedAt: Date.now(),
      events: markRaw([] as CodeRunEvent[]),
      finished: null,
      finishedAt: null,
      ...init,
      output: EMPTY,
    });
    live.set(runId, record);
    currents.set(key, record);
  }

  /** Says why code.run or code.apply started nothing. */
  function refused(key: string, e: SuiteError, init: Pick<RunRecord, 'target' | 'level'>): void {
    const ctx = workbench();
    if (e.code === 'PROMPT_CANCELLED' || e.code === 'CANCELLED')
      ctx.toasts.show({ kind: 'info', title: ctx.i18n.t('code.toast.runCancelled') });
    else if (e.code === 'PREVIEW_REQUIRED' && init.level === 'write')
      refusals.set(key, { reason: 'previewRequired', target: init.target });
    else
      refusals.set(key, {
        reason: 'failed',
        target: init.target,
        text: ctx.i18n.t('code.refusal.failed', {
          title: ctx.i18n.t(init.level === 'apply' ? 'code.toast.applyFailed' : 'code.toast.runFailed'),
          reason: errorText(e, ctx.i18n),
        }),
      });
  }

  /** Starts a run for a tab at the level its params name (a run never assumes one). */
  async function run(key: string, params: CodeRunParams, meta: RunMeta): Promise<void> {
    await start(key, () => workbench().core.code.run(params), {
      target: meta.target,
      level: runLevel(params),
      applyOf: null,
      expectWrites: null,
      scratchpad: meta.scratchpad,
    });
  }

  /**
   * Applies a reviewed Dry run: the core reruns its code from its own record, so only `{ runId }` is sent, and the
   * Apply's events land in the tab that showed the dry run.
   */
  async function apply(key: string, dryRun: RunRecord): Promise<void> {
    if (running(key)) return;
    await start(key, () => workbench().core.code.apply({ runId: dryRun.runId }), {
      target: dryRun.target,
      level: 'apply',
      applyOf: dryRun.runId,
      expectWrites: dryRun.output.writes,
      scratchpad: dryRun.scratchpad,
    });
  }

  /**
   * Cancels the tab's run. NOT_FOUND means the core no longer has it: it just finished (its code.run.finished is
   * already here) or the core restarted and lost it, so no finish will ever come; the run then ends here as cancelled,
   * and the tab can run again.
   */
  async function cancel(key: string): Promise<void> {
    const record = currents.get(key);
    if (!record || record.finished !== null) return;
    try {
      await workbench().core.code.cancel({ runId: record.runId });
    } catch (error) {
      if (toSuiteError(error).code !== 'NOT_FOUND') throw error;
      if (record.finished === null)
        onFinished({
          runId: record.runId,
          durationMs: Date.now() - record.startedAt,
          php: record.output.php === null ? null : { version: record.output.php },
          outcome: 'cancelled',
        });
    }
  }

  /** A stored run a tab shows until it runs (a restored tab's last kept run); never over a run it already has. */
  function showStored(key: string, record: RunRecord): void {
    if (!currents.has(key) && !pending.has(key)) currents.set(key, record);
  }

  /** The tab closed: it no longer shows a run (one still going finishes in the core, into its history). */
  function forget(key: string): void {
    currents.delete(key);
    refusals.delete(key);
  }

  function onEvent({ runId, event }: EventPayload<'code.run.event'>): void {
    const record = live.get(runId);
    if (!record) return;
    record.events.push(event);
    record.output = foldEvent(record.output, event);
  }

  function onFinished(payload: FinishedRun): void {
    const record = live.get(payload.runId);
    if (!record) return;
    live.delete(payload.runId);
    record.finished = payload;
    record.finishedAt = Date.now();
  }

  /** One subscription for every tab: events go to the run they belong to. Returns the function that stops. */
  function listen(ctx: FeatureContext): () => void {
    const offs = [ctx.core.on('code.run.event', onEvent), ctx.core.on('code.run.finished', onFinished)];
    return () => {
      for (const off of offs) off();
    };
  }

  return {
    current,
    find,
    starting,
    running,
    refusal,
    claim,
    release,
    run,
    apply,
    cancel,
    showStored,
    forget,
    listen,
  };
});
