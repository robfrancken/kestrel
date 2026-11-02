import {
  toSuiteError,
  type AiBlocked,
  type AiContextPreview,
  type AiRequest,
  type AiStatus,
  type SuiteError,
} from '@suite/contracts';
import { shallowRef, type ShallowRef } from 'vue';

import type { FeatureContext, QueryEditorHandle } from '#app/shell/types';
import { extractSql } from './answer';
import type { Completion } from './completion';
import { createExplain } from './explain';
import { createSender, requestFor } from './send';

// The assistant (WP 5.17 plan §3.7): Ask, Explain query and Fix error on the query tab on screen, through the
// `queryEditor` service. Each request goes to the core, which builds the context from opted-in connections only; the
// user sees that context before the first send for a connection and provider host, and every time rows are attached.
// SQL reaches the editor only as a suggestion the user accepts, and nothing here runs anything.

export { EXPLAIN_PANEL } from './explain';

/** Rows "Ask about these rows" attaches at first (plan §3.7.3: 1–20). */
export const DEFAULT_ROWS = 10;

/** An error message or hint as a request carries it: well inside the contract's 16 KiB once UTF-8. */
const ERROR_TEXT_MAX = 4000;

export type AskPhase = 'editing' | 'preparing' | 'writing' | 'blocked' | 'failed';

export interface AskState {
  /** Bumped on every open, so a stale answer never lands in a newer box. */
  id: number;
  task: 'generate' | 'fixError';
  tabId: string;
  /** Where the box opens: above the cursor. */
  anchor: { left: number; top: number; bottom: number } | null;
  /** What Accept replaces: the selection, the cursor, or the failed statement. */
  target: { from: number; to: number; text: string };
  prompt: string;
  rows: { resultId: string; count: number } | null;
  /** Fix error: the error the statement failed with. */
  error: AiRequest['error'];
  phase: AskPhase;
  text: string;
  blocked: AiBlocked | null;
  /** Why the last attempt failed: a core error, or `noSql` when the answer held no SQL. */
  failure: SuiteError | 'noSql' | null;
  preview: AiContextPreview | null;
}

/** An error as a request carries it: message and hint cut, its position within the statement. */
export function errorInput(
  error: SuiteError,
  statementFrom: number,
  statementLength: number,
): AiRequest['error'] {
  const offset = error.position ? error.position.offset - statementFrom : null;
  return {
    message: error.message.slice(0, ERROR_TEXT_MAX) || error.code,
    hint: error.hint ? error.hint.slice(0, ERROR_TEXT_MAX) : null,
    engineCode: error.engineCode ? error.engineCode.slice(0, 64) : null,
    position: offset !== null && offset >= 0 && offset <= statementLength ? offset : null,
  };
}

export function createAssistant(ctx: FeatureContext) {
  const status = shallowRef<AiStatus | null>(null);
  const ask = shallowRef<AskState | null>(null);
  /** A suggestion from the assistant shows in an editor. */
  const suggesting = shallowRef(false);
  let seq = 0;
  /** The open box's completion. */
  let run: Completion | null = null;

  const enabled = (): boolean => status.value?.enabled === true;
  const t = (key: string, params?: Record<string, unknown>): string => ctx.i18n.t(key, params);
  /** The tab's handle; null, after saying so, when no query tab is on screen. */
  const editorOf = (tabId?: string): QueryEditorHandle | null => {
    const service = ctx.services.get('queryEditor');
    const handle = tabId === undefined ? service.active() : service.byTab(tabId);
    if (!handle) ctx.toasts.show({ kind: 'info', title: t('aiAssistant.noEditor') });
    return handle;
  };
  const sender = createSender(ctx.core);
  const explainer = createExplain({ ctx, sender, editorOf, nextId: () => ++seq });

  const patchAsk = (id: number, patch: Partial<AskState>): void => {
    if (ask.value?.id === id) ask.value = { ...ask.value, ...patch };
  };

  /** The request the open box sends. */
  const askRequest = (state: AskState, handle: QueryEditorHandle): AiRequest =>
    requestFor(handle, {
      task: state.task,
      prompt: state.task === 'generate' ? state.prompt : '',
      sql: state.target.text === '' ? null : state.target.text,
      error: state.error,
      rows: state.rows,
    });

  /** Opens the box for a task on the tab, replacing any box already open. */
  function openBox(
    handle: QueryEditorHandle,
    parts: Pick<AskState, 'task' | 'target' | 'rows' | 'error'>,
  ): void {
    closeAsk();
    ask.value = {
      ...parts,
      id: ++seq,
      tabId: handle.tabId,
      anchor: handle.editor.cursorCoords(),
      prompt: '',
      phase: 'editing',
      text: '',
      blocked: null,
      failure: null,
      preview: null,
    };
  }

  /** Sends the open box's request, then shows the SQL as a suggestion; Retry sends again. */
  async function sendAsk(): Promise<void> {
    const state = ask.value;
    if (!state || state.phase === 'preparing' || state.phase === 'writing') return;
    if (state.task === 'generate' && state.prompt.trim() === '') return;
    const handle = editorOf(state.tabId);
    if (!handle) {
      closeAsk();
      return;
    }
    const { id } = state;
    patchAsk(id, { phase: 'preparing', text: '', blocked: null, failure: null });
    const outcome = await sender.send(askRequest(state, handle), {
      alive: () => ask.value?.id === id,
      preview: (preview) => patchAsk(id, { preview }),
      started: (completion) => (run = completion),
      text: (text) => patchAsk(id, { phase: 'writing', text }),
    });
    if (ask.value?.id !== id) return;
    run = null;
    if (outcome.kind === 'cancelled') {
      patchAsk(id, { phase: 'editing' });
      return;
    }
    if (outcome.kind === 'blocked') {
      patchAsk(id, { phase: 'blocked', blocked: outcome.blocked });
      return;
    }
    if (outcome.kind === 'failed') {
      patchAsk(id, { phase: 'failed', failure: outcome.error });
      return;
    }
    const sql = extractSql(outcome.text);
    if (sql === '') {
      patchAsk(id, { phase: 'failed', failure: 'noSql', text: outcome.text });
      return;
    }
    await suggest(state, handle, sql);
  }

  /** Shows the SQL in the editor with Accept, Reject and Retry; the box steps aside while it shows. */
  async function suggest(state: AskState, handle: QueryEditorHandle, sql: string): Promise<void> {
    const kept = ask.value;
    ask.value = null;
    suggesting.value = true;
    const { from, to } = state.target;
    // The suggestion's keys (Tab, Escape, ⌘L) answer in the editor.
    handle.editor.focus();
    let choice: Awaited<ReturnType<QueryEditorHandle['editor']['showSuggestion']>>;
    try {
      choice = await handle.editor.showSuggestion({
        from,
        to,
        text: sql,
        mode: to > from ? 'diff' : 'insert',
      });
    } finally {
      suggesting.value = false;
    }
    if (choice !== 'retry' || !kept) {
      handle.editor.focus();
      return;
    }
    // Retry: the same request again, from the context on.
    ask.value = { ...kept, id: ++seq, phase: 'editing', text: '', preview: null };
    await sendAsk();
  }

  function closeAsk(): void {
    run?.cancel();
    run = null;
    sender.cancelReview();
    const tabId = ask.value?.tabId;
    ask.value = null;
    if (tabId !== undefined) ctx.services.get('queryEditor').byTab(tabId)?.editor.focus();
  }

  /** Ask (⌘L): the box above the cursor; from a result's toolbar, with its rows. */
  function openAsk(args: { tabId?: string; resultId?: string } = {}): void {
    const handle = editorOf(args.tabId);
    if (!handle || handle.editor.suggestionShowing()) return;
    openBox(handle, {
      task: 'generate',
      target: handle.selection(),
      rows: args.resultId ? { resultId: args.resultId, count: DEFAULT_ROWS } : null,
      error: null,
    });
  }

  /** Fix with AI: a fix of a failed statement, as a diff over it. */
  async function fixError(args: { tabId?: string; index?: number } = {}): Promise<void> {
    const handle = editorOf(args.tabId);
    if (!handle) return;
    const failed = handle.failed(args.index);
    if (!failed) {
      ctx.toasts.show({
        kind: 'info',
        title: t(args.index === undefined ? 'aiAssistant.fix.none' : 'aiAssistant.fix.changed'),
      });
      return;
    }
    openBox(handle, {
      task: 'fixError',
      target: { from: failed.from, to: failed.to, text: failed.sql },
      rows: null,
      error: errorInput(failed.error, failed.from, failed.sql.length),
    });
    await sendAsk();
  }

  /**
   * The context chip: what was (or would be) sent for the open box or panel, as text. Before anything was sent from
   * the box, the core builds it now; nothing is sent until the user presses Send.
   */
  async function viewContext(): Promise<void> {
    const box = ask.value;
    if (box?.preview) {
      await sender.showReview(box.preview, 'view');
      return;
    }
    if (box) {
      const handle = editorOf(box.tabId);
      if (!handle || (box.task === 'generate' && box.prompt.trim() === '')) {
        ctx.toasts.show({ kind: 'info', title: t('aiAssistant.ask.promptFirst') });
        return;
      }
      try {
        const preview = await ctx.core.ai.context({ request: askRequest(box, handle) });
        patchAsk(box.id, { preview });
        await sender.showReview(preview, 'view');
      } catch (cause) {
        ctx.toasts.show({ kind: 'error', title: toSuiteError(cause).message });
      }
      return;
    }
    const panel = explainer.explain.value;
    if (panel?.preview) await sender.showReview(panel.preview, 'view');
  }

  /** AI turned off: every box, panel and dialog goes, and their runs stop (the core cancels them too). */
  function closeAll(): void {
    closeAsk();
    explainer.close();
    sender.review.value?.answer(false);
  }

  return {
    status: status as ShallowRef<AiStatus | null>,
    ask,
    explain: explainer.explain,
    review: sender.review,
    suggesting,
    enabled,
    openAsk,
    sendAsk,
    closeAsk,
    setPrompt: (prompt: string) => ask.value && (ask.value = { ...ask.value, prompt }),
    setRowCount: (count: number) =>
      ask.value?.rows && (ask.value = { ...ask.value, rows: { ...ask.value.rows, count } }),
    fixError,
    explainQuery: explainer.explainQuery,
    explainPlan: explainer.explainPlan,
    cancelExplain: explainer.cancel,
    closeExplain: explainer.close,
    viewContext,
    closeAll,
  };
}

export type Assistant = ReturnType<typeof createAssistant>;

let current: Assistant | null = null;

/** The window's assistant, for the feature's components. */
export const useAssistant = (): Assistant | null => current;

export function setAssistant(assistant: Assistant | null): void {
  current = assistant;
}
