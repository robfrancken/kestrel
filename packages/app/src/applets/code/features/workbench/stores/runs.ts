import {
  runLevel,
  toSuiteError,
  type CodeRunEvent,
  type CodeValueNode,
  type CoreMethods,
  type EventPayload,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { markRaw, shallowReactive } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { workbench } from '../composables/context';
import type { TargetChoice } from './targets';

// Run-code design §3.4 and §4: runs and their events. Events arrive routed by runId; a tab shows only its current
// run, so a newer run in the same tab hides what an older one still sends (it still reaches the older run's record,
// for its history entry). Each scratchpad keeps its last 20 finished runs in memory for the window's lifetime;
// nothing about a run is persisted.

export const HISTORY_SIZE = 20;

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
}

export interface RunRecord {
  runId: string;
  startedAt: number;
  /** As received; not reactive. */
  events: CodeRunEvent[];
  finished: FinishedRun | null;
  target: TargetChoice;
  rollback: boolean;
  /** The scratchpad's refKey, for its history. */
  scratchpad: string;
  output: RunOutput;
}

const EMPTY: RunOutput = Object.freeze({
  result: null,
  dumps: [],
  output: [],
  queries: [],
  exception: null,
  statuses: [],
  php: null,
  rolledBack: false,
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
      return output; // the Writes tab arrives with C8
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
      };
  }
}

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
  /** Finished runs per scratchpad, newest first. */
  const histories = shallowReactive(new Map<string, readonly RunRecord[]>());

  const current = (key: string): RunRecord | null => currents.get(key) ?? null;
  const starting = (key: string): boolean => pending.has(key);
  const running = (key: string): boolean => {
    const record = currents.get(key);
    return pending.has(key) || (record !== undefined && record.finished === null);
  };
  const history = (scratchpad: string): readonly RunRecord[] => histories.get(scratchpad) ?? [];

  /**
   * Marks a tab as starting a run, at once: whatever is decided before `run` (the target, the rollback) takes a round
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

  /** Starts a run for a tab; a cancelled confirmation leaves the tab as it was, with an info toast. */
  async function run(key: string, params: CodeRunParams, meta: RunMeta): Promise<void> {
    const ctx = workbench();
    pending.add(key);
    let runId: string;
    try {
      ({ runId } = await ctx.core.code.run(params));
    } catch (error) {
      const e = toSuiteError(error);
      if (e.code === 'PROMPT_CANCELLED' || e.code === 'CANCELLED')
        ctx.toasts.show({ kind: 'info', title: ctx.i18n.t('code.toast.runCancelled') });
      else
        ctx.toasts.show({ kind: 'error', title: ctx.i18n.t('code.toast.runFailed'), description: e.message });
      return;
    } finally {
      pending.delete(key);
    }
    const record: RunRecord = shallowReactive({
      runId,
      startedAt: Date.now(),
      events: markRaw([] as CodeRunEvent[]),
      finished: null,
      target: meta.target,
      rollback: runLevel(params) === 'dryRun',
      scratchpad: meta.scratchpad,
      output: EMPTY,
    });
    live.set(runId, record);
    currents.set(key, record);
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

  /** The tab closed: it no longer shows a run (a run still going finishes into its scratchpad's history). */
  function forget(key: string): void {
    currents.delete(key);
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
    histories.set(record.scratchpad, [record, ...history(record.scratchpad)].slice(0, HISTORY_SIZE));
  }

  /** One subscription for every tab: events go to the run they belong to. Returns the function that stops. */
  function listen(ctx: FeatureContext): () => void {
    const offs = [ctx.core.on('code.run.event', onEvent), ctx.core.on('code.run.finished', onFinished)];
    return () => {
      for (const off of offs) off();
    };
  }

  return { current, starting, running, history, claim, release, run, cancel, forget, listen };
});
