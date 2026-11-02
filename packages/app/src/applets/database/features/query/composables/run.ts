import {
  toSuiteError,
  type QueryParams,
  type RunOrigin,
  type SuiteError,
  type SessionKey,
} from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { statementAt, type SqlDialect } from '@suite/sql-tools';
import { shallowRef, type ShallowRef } from 'vue';

import type { useSettingsStore } from '#app/shell/stores/settings';
import type { ServiceRegistry } from '#app/shell/types';
import { disposeResultEditing } from '../editing/use-result-editing';
import { createResultView, type ResultView } from './result-view';
import type { ResultEntry, RunTracker } from './run-events';

// The run flow (WP 2.3 item 3, SQL-3). Every run goes through query.run on the tab's session; a
// ConfirmationRequired goes to the executionConfirm service and, only if confirmed, is retried with its token.
// Results of the previous run are closed when a new run starts, unless pinned. A run that takes in any text accepted
// from the AI goes with origin `ai`, which asks before every write (WP 5.17 plan §3.7.4).

export type RunOutcome = 'started' | 'cancelled' | 'failed' | 'busy' | 'empty';

export interface RunOptions {
  explain?: boolean;
}

export interface RunFlowDeps {
  core: CoreClient;
  services: ServiceRegistry;
  settings: ReturnType<typeof useSettingsStore>;
  connectionId: string;
  sessionKey: SessionKey;
  tracker: RunTracker;
  running: ShallowRef<boolean>;
  text(): string;
  cursor(): number;
  selection(): { from: number; to: number } | null;
  dialect(): SqlDialect;
  /** Before a run replaces these results: false cancels the run (pending result edits, WP 3.1). */
  beforeReplace?(resultIds: string[]): Promise<boolean>;
  /**
   * The values of the text's parameters (WP 5.13): undefined when it has none, null when the user cancelled the
   * values dialog. Throws when it can't ask (too many parameters).
   */
  askParams?(sql: string): Promise<QueryParams | null | undefined>;
  /** Whether [from, to) of the text holds AI text (WP 5.17): its run goes with origin `ai`. */
  aiTextIn?(from: number, to: number): boolean;
}

/** The origin of a run of [from, to): `ai` when any of it is AI text (WP 5.17 plan §3.7.4). */
export const runOrigin = (aiTextIn: ((from: number, to: number) => boolean) | undefined, from: number, to: number): RunOrigin =>
  aiTextIn?.(from, to) ? 'ai' : 'editor';

export interface RunFlow {
  /** Why the last run couldn't start (READ_ONLY_VIOLATION, a lost connection…). */
  readonly failure: ShallowRef<SuiteError | null>;
  /** Pinned results of earlier runs, kept when a new run starts. */
  readonly pinned: ShallowRef<ResultEntry[]>;
  /** The sub-tab on show: 'messages' or a result id. */
  readonly active: ShallowRef<string>;
  /** Sort and filter state per result id, created when a result is first shown. */
  readonly views: Map<string, ResultView>;
  /** Shows a sub-tab: 'messages' or a result id. */
  select(id: string): void;
  viewOf(entry: ResultEntry): ResultView;
  run(sql: string, sqlOffset: number, options?: RunOptions): Promise<RunOutcome>;
  /** The selection, or else the statement at the cursor. */
  runStatement(options?: RunOptions): Promise<RunOutcome>;
  runAll(options?: RunOptions): Promise<RunOutcome>;
  cancel(): Promise<void>;
  setPinned(resultId: string, pinned: boolean): void;
  /** Closes every result, pinned or not (the tab is closing). */
  closeAll(): Promise<void>;
}

/** The selection, or else the statement at the cursor, with where it starts in the text. */
export function currentStatement(
  text: string,
  selection: { from: number; to: number } | null,
  cursor: number,
  dialect: SqlDialect,
): { sql: string; offset: number } | null {
  if (selection && selection.to > selection.from)
    return { sql: text.slice(selection.from, selection.to), offset: selection.from };
  const statement = statementAt(text, cursor, dialect);
  return statement ? { sql: statement.text, offset: statement.start } : null;
}

export function createRunFlow(deps: RunFlowDeps): RunFlow {
  const { core, tracker, running } = deps;
  const failure = shallowRef<SuiteError | null>(null);
  const pinned = shallowRef<ResultEntry[]>([]);
  const active = shallowRef('messages');
  const views = new Map<string, ResultView>();
  /** The values dialog is open for a run: another run until it closes is 'busy'. */
  let asking = false;

  // The first result of a run comes to the front; a run with an error or no results shows Messages.
  tracker.onResultOpened((entry) => {
    const state = tracker.state.value;
    if (state?.results[0] === entry || state?.results.length === 1) active.value = entry.info.resultId;
  });
  tracker.onFinished((state) => {
    running.value = false;
    if (state.results.length === 0 || state.messages.some((m) => m.status === 'error'))
      active.value = 'messages';
  });

  async function close(entries: ResultEntry[]): Promise<void> {
    if (entries.length === 0) return;
    for (const entry of entries) {
      entry.source.dispose();
      disposeResultEditing(entry.info.resultId);
      views.get(entry.info.resultId)?.dispose();
      views.delete(entry.info.resultId);
    }
    await core.results.close({ resultIds: entries.map((e) => e.info.resultId) }).catch(() => undefined);
  }

  /**
   * When a new run starts: keeps pinned results and closes the rest. The new run is followed first, so its events
   * (which can all arrive during the close) reach its results as they open.
   */
  function retire(begin: () => void): void {
    const results = tracker.state.value?.results ?? [];
    pinned.value = [...pinned.value, ...results.filter((r) => r.pinned)];
    begin();
    void close(results.filter((r) => !r.pinned));
  }

  async function run(sql: string, sqlOffset: number, options: RunOptions = {}): Promise<RunOutcome> {
    if (running.value || asking) return 'busy';
    if (sql.trim() === '') return 'empty';
    // The values first (WP 5.13): a cancelled dialog leaves the results and the session as they were.
    let values: QueryParams | undefined;
    if (deps.askParams) {
      asking = true;
      try {
        const asked = await deps.askParams(sql);
        if (asked === null) return 'cancelled';
        values = asked;
      } catch (error) {
        failure.value = toSuiteError(error);
        return 'failed';
      } finally {
        asking = false;
      }
    }
    const replaced = (tracker.state.value?.results ?? [])
      .filter((r) => !r.pinned)
      .map((r) => r.info.resultId);
    if (deps.beforeReplace && !(await deps.beforeReplace(replaced))) return 'cancelled';
    if (running.value) return 'busy';
    running.value = true;
    failure.value = null;
    const origin = runOrigin(deps.aiTextIn, sqlOffset, sqlOffset + sql.length);
    const params = {
      connectionId: deps.connectionId,
      sessionKey: deps.sessionKey,
      sql,
      sqlOffset,
      origin,
      ...(values ? { params: values } : {}),
      options: { stopOnError: deps.settings.get('query.stopOnError'), explain: options.explain ?? false },
    };
    try {
      tracker.expect();
      let response = await core.query.run(params);
      if (response.status === 'needsConfirmation') {
        tracker.abandon();
        const confirmed = await deps.services
          .get('executionConfirm')
          .confirm({ ...response, origin, ...(values ? { params: values } : {}) });
        if (!confirmed) {
          running.value = false;
          return 'cancelled';
        }
        tracker.expect();
        response = await core.query.run({ ...params, confirmationToken: response.token });
        if (response.status === 'needsConfirmation') {
          tracker.abandon();
          running.value = false;
          return 'cancelled';
        }
      }
      const { runId, statements } = response;
      retire(() => tracker.begin(runId, statements, sqlOffset, options.explain ?? false));
      return 'started';
    } catch (error) {
      tracker.abandon();
      failure.value = toSuiteError(error);
      running.value = false;
      return 'failed';
    }
  }

  return {
    failure,
    pinned,
    active,
    views,
    select(id) {
      active.value = id;
    },
    viewOf(entry) {
      let view = views.get(entry.info.resultId);
      if (!view) {
        view = createResultView(core, entry);
        views.set(entry.info.resultId, view);
      }
      return view;
    },
    run,
    runStatement(options) {
      const statement = currentStatement(deps.text(), deps.selection(), deps.cursor(), deps.dialect());
      return statement ? run(statement.sql, statement.offset, options) : Promise.resolve('empty');
    },
    runAll: (options) => run(deps.text(), 0, options),
    async cancel() {
      const state = tracker.state.value;
      if (state && !state.finished) await core.query.cancel({ runId: state.runId });
    },
    setPinned(resultId, value) {
      const state = tracker.state.value;
      if (state?.results.some((r) => r.info.resultId === resultId))
        tracker.state.value = {
          ...state,
          results: state.results.map((r) => (r.info.resultId === resultId ? { ...r, pinned: value } : r)),
        };
      const kept = pinned.value.find((r) => r.info.resultId === resultId);
      if (kept && !value) {
        // An earlier run's result that is no longer pinned goes away now.
        pinned.value = pinned.value.filter((r) => r !== kept);
        void close([kept]);
        if (active.value === resultId) active.value = 'messages';
      }
    },
    async closeAll() {
      const all = [...pinned.value, ...(tracker.state.value?.results ?? [])];
      pinned.value = [];
      await close(all);
    },
  };
}
