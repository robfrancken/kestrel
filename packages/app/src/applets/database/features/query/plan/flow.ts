import {
  toSuiteError,
  type DriverCapabilities,
  type ExplainPlan,
  type SessionKey,
  type SuiteError,
} from '@suite/contracts';
import { splitStatements, type SqlDialect } from '@suite/sql-tools';
import { shallowRef, type ShallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { runOrigin, type RunFlow } from '../composables/run';

// The visual plan's flow (WP 5.9 plan §2.2 and §2.5, Task F1a). explain.plan on the tab's session for one statement:
// planned only, unless the caller asks for ANALYZE, which the core runs (and rolls back) only once the user confirms
// it. Nothing remembers that choice (query lens amendment 3). Without the driver feature `explainPlan`, the text
// EXPLAIN runs instead. A plan and a run share the tab's `running`, so only one of them goes at a time.

/** The results area's id for the Plan sub-tab. */
export const PLAN_TAB = 'plan';

export interface PlanState {
  status: 'running' | 'done' | 'failed' | 'cancelled';
  sql: string;
  /** Where `sql` starts in the editor. */
  sqlOffset: number;
  analyze: boolean;
  plan: ExplainPlan | null;
  error: SuiteError | null;
}

export type PlanOutcome = 'done' | 'cancelled' | 'failed' | 'busy' | 'empty' | 'fallback';

export interface PlanFlowDeps {
  ctx: Pick<FeatureContext, 'core' | 'services' | 'toasts' | 'i18n'>;
  connectionId: string;
  sessionKey: SessionKey;
  /** The tab's, shared with its run flow. */
  running: ShallowRef<boolean>;
  flow: Pick<RunFlow, 'active' | 'select' | 'runStatement'>;
  /** The selection, or else the statement at the cursor. */
  statement(): { sql: string; offset: number } | null;
  dialect(): SqlDialect;
  capabilities(): DriverCapabilities | null;
  /** Marks an error in the editor at a document offset. */
  mark(offset: number, message: string): void;
  /** Whether [from, to) of the text holds AI text (WP 5.17): its plan, and its ANALYZE above all, go with origin `ai`. */
  aiTextIn?(from: number, to: number): boolean;
}

export interface PlanFlow {
  readonly state: ShallowRef<PlanState | null>;
  /** The selection, or else the statement at the cursor, unless `statement` names one; one statement only. */
  explain(opts: { analyze: boolean; statement?: { sql: string; offset: number } }): Promise<PlanOutcome>;
  /**
   * Shows a plan made elsewhere (WP 5.10: another session's statement, from explain.running) for `sql`, the tab's
   * whole text, in the Plan sub-tab. It plans and runs nothing, and replaces whatever the sub-tab showed.
   */
  show(input: { sql: string; plan: ExplainPlan }): void;
  cancel(): void;
  /** Aborts a running plan (the tab is going). */
  dispose(): void;
}

export function createPlanFlow(deps: PlanFlowDeps): PlanFlow {
  const { ctx, running } = deps;
  const state = shallowRef<PlanState | null>(null);
  let current: AbortController | null = null;

  const oneStatement = (): PlanOutcome => {
    ctx.toasts.show({ kind: 'error', title: ctx.i18n.t('query.plan.oneStatement') });
    return 'failed';
  };

  async function explain(opts: {
    analyze: boolean;
    statement?: { sql: string; offset: number };
  }): Promise<PlanOutcome> {
    if (running.value) return 'busy';
    if (!deps.capabilities()?.features?.includes('explainPlan')) {
      await deps.flow.runStatement({ explain: true });
      return 'fallback';
    }
    const target = opts.statement ?? deps.statement();
    if (!target || target.sql.trim() === '') return 'empty';
    if (splitStatements(target.sql, deps.dialect()).length > 1) return oneStatement();

    const { analyze } = opts;
    const previous = { state: state.value, tab: deps.flow.active.value };
    const controller = new AbortController();
    current = controller;
    running.value = true;
    state.value = {
      status: 'running',
      sql: target.sql,
      sqlOffset: target.offset,
      analyze,
      plan: null,
      error: null,
    };
    deps.flow.select(PLAN_TAB);
    const settle = (next: Partial<PlanState>): void => {
      if (state.value?.status === 'running') state.value = { ...state.value, ...next };
    };
    // Back to what was on show: the user said no, so nothing happened.
    const restore = (): void => {
      state.value = previous.state;
      if (deps.flow.active.value === PLAN_TAB) deps.flow.select(previous.tab);
    };
    const origin = runOrigin(deps.aiTextIn, target.offset, target.offset + target.sql.length);
    const params = {
      connectionId: deps.connectionId,
      sessionKey: deps.sessionKey,
      sql: target.sql,
      origin,
      ...(analyze ? { analyze: true } : {}),
    };
    const options = { signal: controller.signal };
    try {
      let response = await ctx.core.explain.plan(params, options);
      if (response.status === 'needsConfirmation') {
        const confirmed = await ctx.services.get('executionConfirm').confirm({
          ...response,
          origin,
          ...(analyze ? { note: ctx.i18n.t('query.plan.analyzeNote') } : {}),
        });
        if (controller.signal.aborted) {
          settle({ status: 'cancelled' });
          return 'cancelled';
        }
        if (!confirmed) {
          restore();
          return 'cancelled';
        }
        response = await ctx.core.explain.plan({ ...params, confirmationToken: response.token }, options);
        if (response.status === 'needsConfirmation') {
          restore();
          return 'cancelled';
        }
      }
      settle({ status: 'done', plan: response.plan });
      return 'done';
    } catch (cause) {
      const error = toSuiteError(cause);
      if (error.code === 'CANCELLED') {
        settle({ status: 'cancelled' });
        return 'cancelled';
      }
      if (error.code === 'INVALID_INPUT' && error.data?.['reason'] === 'oneStatement') {
        restore();
        return oneStatement();
      }
      settle({ status: 'failed', error });
      const offset = error.position?.offset;
      if (offset !== undefined && offset <= target.sql.length)
        deps.mark(target.offset + offset, error.message);
      return 'failed';
    } finally {
      if (current === controller) current = null;
      running.value = false;
    }
  }

  function show({ sql, plan }: { sql: string; plan: ExplainPlan }): void {
    current?.abort();
    state.value = { status: 'done', sql, sqlOffset: 0, analyze: plan.analyzed, plan, error: null };
    deps.flow.select(PLAN_TAB);
  }

  const cancel = (): void => current?.abort();
  return { state, explain, show, cancel, dispose: cancel };
}
