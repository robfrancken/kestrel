import type {
  AiBlocked,
  AiContextPreview,
  AiRequest,
  ExplainPlan,
  ExplainPlanWithoutRaw,
  SuiteError,
} from '@suite/contracts';
import { shallowRef } from 'vue';

import type { FeatureContext, QueryEditorHandle } from '#app/shell/types';
import type { Completion } from './completion';
import { requestFor, type Sender } from './send';

// Explain query and Why is this slow? (WP 5.17 plan §3.7.3, AI-7): the selection, or the statement at the cursor,
// explained in the side panel; or the plan on show, with its statement, and nothing else of the tab. The plan goes
// without its raw text; the core strips its relations' connection ids before anything leaves. The answer is text;
// nothing in the panel inserts or runs anything.

/** The explain panel's id. */
export const EXPLAIN_PANEL = 'aiAssistant';

export type ExplainPhase = 'preparing' | 'writing' | 'done' | 'blocked' | 'failed' | 'cancelled';

export interface ExplainState {
  /** Bumped on every request, so a stale answer never lands in a newer one. */
  id: number;
  tabId: string;
  task: 'explainQuery' | 'explainPlan';
  sql: string;
  phase: ExplainPhase;
  text: string;
  blocked: AiBlocked | null;
  failure: SuiteError | null;
  truncated: boolean;
  preview: AiContextPreview | null;
}

/** The plan as a request carries it: never the engine's raw text, which the core doesn't send either. */
export function withoutRaw(plan: ExplainPlan): ExplainPlanWithoutRaw {
  const { engine, analyzed, root, planningMs, executionMs, highlights, truncated } = plan;
  return { engine, analyzed, root, planningMs, executionMs, highlights, truncated };
}

export function createExplain(deps: {
  ctx: Pick<FeatureContext, 'panels' | 'toasts' | 'i18n'>;
  sender: Sender;
  /** The tab's handle, after telling the user when there is none. */
  editorOf(tabId?: string): QueryEditorHandle | null;
  nextId(): number;
}) {
  const { ctx, sender } = deps;
  const explain = shallowRef<ExplainState | null>(null);
  let run: Completion | null = null;

  const patch = (id: number, next: Partial<ExplainState>): void => {
    if (explain.value?.id === id) explain.value = { ...explain.value, ...next };
  };

  async function explainQuery(args: { tabId?: string } = {}): Promise<void> {
    const handle = deps.editorOf(args.tabId);
    if (!handle) return;
    const selection = handle.selection();
    const sql = selection.text.trim() !== '' ? selection.text : (handle.statementAt()?.sql ?? '');
    if (sql.trim() === '') {
      ctx.toasts.show({ kind: 'info', title: ctx.i18n.t('aiAssistant.explain.noStatement') });
      return;
    }
    await ask(handle, { task: 'explainQuery', sql });
  }

  async function explainPlan(args: { tabId?: string } = {}): Promise<void> {
    const handle = deps.editorOf(args.tabId);
    if (!handle) return;
    const shown = handle.plan();
    if (!shown) {
      ctx.toasts.show({ kind: 'info', title: ctx.i18n.t('aiAssistant.explain.noPlan') });
      return;
    }
    await ask(handle, { task: 'explainPlan', sql: shown.sql, plan: withoutRaw(shown.plan) });
  }

  async function ask(
    handle: QueryEditorHandle,
    parts: { task: ExplainState['task']; sql: string } & Pick<Partial<AiRequest>, 'plan'>,
  ): Promise<void> {
    const { task, sql } = parts;
    close();
    const id = deps.nextId();
    explain.value = {
      id,
      tabId: handle.tabId,
      task,
      sql,
      phase: 'preparing',
      text: '',
      blocked: null,
      failure: null,
      truncated: false,
      preview: null,
    };
    ctx.panels.open(EXPLAIN_PANEL);
    const outcome = await sender.send(requestFor(handle, parts), {
      alive: () => explain.value?.id === id,
      preview: (preview) => patch(id, { preview }),
      started: (completion) => (run = completion),
      text: (text) => patch(id, { phase: 'writing', text }),
    });
    if (explain.value?.id !== id) return;
    run = null;
    if (outcome.kind === 'done')
      patch(id, { phase: 'done', text: outcome.text, truncated: outcome.truncated });
    else if (outcome.kind === 'blocked') patch(id, { phase: 'blocked', blocked: outcome.blocked });
    else if (outcome.kind === 'failed') patch(id, { phase: 'failed', failure: outcome.error });
    else patch(id, { phase: 'cancelled' });
  }

  /** Stops the answer, keeping what came so far. */
  function cancel(): void {
    run?.cancel();
    sender.cancelReview();
  }

  function close(): void {
    cancel();
    run = null;
    explain.value = null;
  }

  return { explain, explainQuery, explainPlan, cancel, close };
}
