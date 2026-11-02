import type { QueryProgress, SuiteError, ResultInfo, StatementSummary } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { markRaw, shallowRef, type ShallowRef } from 'vue';

import { createResultRowSource, type ResultRowSource } from '#app/shared/grid/result-row-source';

// A run's progress (WP 2.3 items 3–4), reduced from the query.* events of spec 02 §5.10 into one state object per
// run: a message per statement and a result per row-returning statement. The state is replaced, never mutated, so a
// shallowRef carries it; rows stay in the row sources.

export type MessageStatus = 'pending' | 'running' | 'ok' | 'error' | 'cancelled' | 'skipped';

export interface StatementMessage {
  index: number;
  sql: string;
  /** Document offsets of the statement. */
  from: number;
  to: number;
  status: MessageStatus;
  durationMs: number | null;
  rowsAffected: number | null;
  notices: string[];
  error: SuiteError | null;
  resultId: string | null;
  command: string | null;
  /** The core wrote the parameter values into the statement as literals: its driver can't bind (WP 5.13). */
  paramsInlined?: boolean;
  /** What the server has read so far while the statement runs, when its engine reports it (WP 5.5: ClickHouse). */
  progress?: QueryProgress;
}

export interface ResultEntry {
  info: ResultInfo;
  /** "SELECT … orders". */
  title: string;
  source: ResultRowSource;
  pinned: boolean;
}

export interface RunState {
  runId: string;
  sqlOffset: number;
  explain: boolean;
  statements: StatementSummary[];
  messages: StatementMessage[];
  results: ResultEntry[];
  /** `Date.now()` when the run started, for the elapsed timer. */
  startedAt: number;
  finished: boolean;
  status: 'running' | 'ok' | 'error' | 'cancelled';
  durationMs: number | null;
}

const RELATION_AFTER =
  /\b(?:from|into|update|join|table)\s+((?:[`"[]?[\w$.]+[`"\]]?\.)*[`"[]?[\w$]+[`"\]]?)/i;

/** A result tab's name: the statement's first keyword and the first relation it names ("SELECT … orders"). */
export function resultTitle(sql: string): string {
  const text = sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .trim();
  const command = (/^\w+/.exec(text)?.[0] ?? '').toUpperCase();
  const relation = RELATION_AFTER.exec(text)?.[1];
  const name = relation
    ?.split('.')
    .pop()
    ?.replace(/[`"[\]]/g, '');
  if (!command) return text.slice(0, 30);
  return name ? `${command} … ${name}` : command;
}

type QueryEvent =
  | { event: 'query.statementStarted'; payload: { runId: string; index: number } }
  | { event: 'query.resultOpened'; payload: { runId: string; index: number; result: ResultInfo } }
  | { event: 'query.statementProgress'; payload: { runId: string; index: number; progress: QueryProgress } }
  | {
      event: 'query.statementFinished';
      payload: {
        runId: string;
        index: number;
        status: 'ok' | 'error' | 'cancelled' | 'skipped';
        durationMs: number;
        rowsAffected: number | null;
        notices: string[];
        error: SuiteError | null;
        resultId: string | null;
        command: string | null;
        paramsInlined?: boolean;
      };
    }
  | {
      event: 'query.runFinished';
      payload: { runId: string; status: 'ok' | 'error' | 'cancelled'; durationMs: number };
    };

export interface RunTracker {
  readonly state: ShallowRef<RunState | null>;
  /** Starts buffering events: query.run is about to be called and its runId isn't known yet. */
  expect(): void;
  /** Stops buffering (the run didn't start). */
  abandon(): void;
  /** Follows a started run; buffered events for it are applied. */
  begin(runId: string, statements: StatementSummary[], sqlOffset: number, explain: boolean): void;
  /** Called when a run finishes. */
  onFinished(listener: (state: RunState) => void): void;
  /** Called when a result opens. */
  onResultOpened(listener: (entry: ResultEntry) => void): void;
  /** Called with each statement as it finishes. */
  onStatementFinished(listener: (message: StatementMessage, state: RunState) => void): void;
  dispose(): void;
}

export function createRunTracker(core: CoreClient): RunTracker {
  const state = shallowRef<RunState | null>(null);
  let buffering = false;
  const buffer: QueryEvent[] = [];
  const finishedListeners: ((state: RunState) => void)[] = [];
  const statementListeners: ((message: StatementMessage, state: RunState) => void)[] = [];
  const resultListeners: ((entry: ResultEntry) => void)[] = [];

  const patchMessage = (run: RunState, index: number, patch: Partial<StatementMessage>): RunState => ({
    ...run,
    messages: run.messages.map((m) => (m.index === index ? { ...m, ...patch } : m)),
  });

  function apply(item: QueryEvent): void {
    const run = state.value;
    if (!run || item.payload.runId !== run.runId || run.finished) return;
    switch (item.event) {
      case 'query.statementStarted':
        state.value = patchMessage(run, item.payload.index, { status: 'running' });
        return;
      case 'query.statementProgress':
        state.value = patchMessage(run, item.payload.index, { progress: item.payload.progress });
        return;
      case 'query.resultOpened': {
        const { result, index } = item.payload;
        const message = run.messages.find((m) => m.index === index);
        const entry: ResultEntry = {
          info: result,
          title: `${run.explain ? 'EXPLAIN ' : ''}${resultTitle(message?.sql ?? '')}`,
          source: markRaw(createResultRowSource(core, result)),
          pinned: false,
        };
        state.value = { ...run, results: [...run.results, markRaw(entry)] };
        for (const listener of resultListeners) listener(entry);
        return;
      }
      case 'query.statementFinished': {
        const p = item.payload;
        const next = patchMessage(run, p.index, {
          status: p.status,
          durationMs: p.durationMs,
          rowsAffected: p.rowsAffected,
          notices: p.notices,
          error: p.error,
          resultId: p.resultId,
          command: p.command,
          ...(p.paramsInlined ? { paramsInlined: true } : {}),
        });
        state.value = next;
        const message = next.messages.find((m) => m.index === p.index);
        if (message) for (const listener of statementListeners) listener(message, next);
        return;
      }
      case 'query.runFinished': {
        const next: RunState = {
          ...run,
          finished: true,
          status: item.payload.status,
          durationMs: item.payload.durationMs,
          // A statement the run never reached (cancelled before it started) reads as skipped.
          messages: run.messages.map((m) =>
            m.status === 'pending' || m.status === 'running'
              ? { ...m, status: item.payload.status === 'cancelled' ? 'cancelled' : 'skipped' }
              : m,
          ),
        };
        state.value = next;
        for (const listener of finishedListeners) listener(next);
      }
    }
  }

  const receive = (item: QueryEvent): void => {
    if (state.value && !state.value.finished && item.payload.runId === state.value.runId) apply(item);
    else if (buffering) buffer.push(item);
  };

  const offs = [
    core.on('query.statementStarted', (payload) => receive({ event: 'query.statementStarted', payload })),
    core.on('query.resultOpened', (payload) => receive({ event: 'query.resultOpened', payload })),
    core.on('query.statementProgress', (payload) => receive({ event: 'query.statementProgress', payload })),
    core.on('query.statementFinished', (payload) => receive({ event: 'query.statementFinished', payload })),
    core.on('query.runFinished', (payload) => receive({ event: 'query.runFinished', payload })),
  ];

  return {
    state,
    expect() {
      buffering = true;
      buffer.length = 0;
    },
    abandon() {
      buffering = false;
      buffer.length = 0;
    },
    begin(runId, statements, sqlOffset, explain) {
      state.value = {
        runId,
        sqlOffset,
        explain,
        statements,
        messages: statements.map((s) => ({
          index: s.index,
          sql: s.sql,
          from: sqlOffset + s.start,
          to: sqlOffset + s.end,
          status: 'pending',
          durationMs: null,
          rowsAffected: null,
          notices: [],
          error: null,
          resultId: null,
          command: null,
        })),
        results: [],
        startedAt: Date.now(),
        finished: false,
        status: 'running',
        durationMs: null,
      };
      buffering = false;
      const pending = buffer.splice(0);
      for (const item of pending) apply(item);
    },
    onFinished: (listener) => void finishedListeners.push(listener),
    onStatementFinished: (listener) => void statementListeners.push(listener),
    onResultOpened: (listener) => void resultListeners.push(listener),
    dispose() {
      for (const off of offs) off();
    },
  };
}
