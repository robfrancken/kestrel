import { toFtError, type FtError, type SessionKey } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { statementAt, type SqlDialect } from '@suite/sql-tools';
import { shallowRef, type ShallowRef } from 'vue';

import type { useSettingsStore } from '../../../../../shell/stores/settings';
import type { ServiceRegistry } from '../../../../../shell/types';
import type { ResultEntry, RunTracker } from './run-events';

// The run flow (WP 2.3 item 3, SQL-3). Every run goes through query.run on the tab's session; a
// ConfirmationRequired goes to the executionConfirm service and, only if confirmed, is retried with its token.
// Results of the previous run are closed when a new run starts, unless pinned.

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
}

export interface RunFlow {
  /** Why the last run couldn't start (READ_ONLY_VIOLATION, a lost connection…). */
  readonly failure: ShallowRef<FtError | null>;
  /** Pinned results of earlier runs, kept when a new run starts. */
  readonly pinned: ShallowRef<ResultEntry[]>;
  run(sql: string, sqlOffset: number, options?: RunOptions): Promise<RunOutcome>;
  /** The selection, or else the statement at the cursor. */
  runStatement(options?: RunOptions): Promise<RunOutcome>;
  runAll(options?: RunOptions): Promise<RunOutcome>;
  cancel(): Promise<void>;
  setPinned(resultId: string, pinned: boolean): void;
  /** Closes every result, pinned or not (the tab is closing). */
  closeAll(): Promise<void>;
}

export function createRunFlow(deps: RunFlowDeps): RunFlow {
  const { core, tracker, running } = deps;
  const failure = shallowRef<FtError | null>(null);
  const pinned = shallowRef<ResultEntry[]>([]);

  tracker.onFinished(() => {
    running.value = false;
  });

  async function close(entries: ResultEntry[]): Promise<void> {
    if (entries.length === 0) return;
    for (const entry of entries) entry.source.dispose();
    await core.results.close({ resultIds: entries.map((e) => e.info.resultId) }).catch(() => undefined);
  }

  /** Before a new run: keeps pinned results, closes the rest. */
  async function retire(): Promise<void> {
    const results = tracker.state.value?.results ?? [];
    pinned.value = [...pinned.value, ...results.filter((r) => r.pinned)];
    await close(results.filter((r) => !r.pinned));
  }

  async function run(sql: string, sqlOffset: number, options: RunOptions = {}): Promise<RunOutcome> {
    if (running.value) return 'busy';
    if (sql.trim() === '') return 'empty';
    running.value = true;
    failure.value = null;
    const params = {
      connectionId: deps.connectionId,
      sessionKey: deps.sessionKey,
      sql,
      sqlOffset,
      options: { stopOnError: deps.settings.get('query.stopOnError'), explain: options.explain ?? false },
    };
    try {
      tracker.expect();
      let response = await core.query.run(params);
      if (response.status === 'needsConfirmation') {
        tracker.abandon();
        const confirmed = await deps.services
          .get('executionConfirm')
          .confirm({ ...response, origin: 'editor' });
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
      await retire();
      tracker.begin(response.runId, response.statements, sqlOffset, options.explain ?? false);
      return 'started';
    } catch (error) {
      tracker.abandon();
      failure.value = toFtError(error);
      running.value = false;
      return 'failed';
    }
  }

  return {
    failure,
    pinned,
    run,
    runStatement(options) {
      const text = deps.text();
      const selection = deps.selection();
      if (selection && selection.to > selection.from)
        return run(text.slice(selection.from, selection.to), selection.from, options);
      const statement = statementAt(text, deps.cursor(), deps.dialect());
      if (!statement) return Promise.resolve('empty');
      return run(statement.text, statement.start, options);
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
      }
    },
    async closeAll() {
      const all = [...pinned.value, ...(tracker.state.value?.results ?? [])];
      pinned.value = [];
      await close(all);
    },
  };
}
