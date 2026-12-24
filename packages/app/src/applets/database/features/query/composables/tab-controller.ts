import { suiteError, type CodeInlineReason, type Draft, type TabState } from '@suite/contracts';
import type {
  AiMarksSnapshot,
  CursorChangeEvent,
  ErrorMarker,
  RunEvent,
  SchemaProvider,
  SqlEditorApi,
} from '@suite/sql-editor';
import type { SqlDialect } from '@suite/sql-tools';
import { effectScope, nextTick, shallowRef, watch, type ShallowRef } from 'vue';

import { dialectOf } from '#app/shared/dialect';
import type { useConnectionsStore } from '#app/shell/stores/connections';
import type { useSettingsStore } from '#app/shell/stores/settings';
import type { FeatureContext } from '#app/shell/types';
import { disposePendingPrompt, settlePendingEdits } from '../editing/pending';
import { pendingResults } from '../editing/use-result-editing';
import { createFileBacking, type FileBacking, type QueryFile } from '../files/backing';
import { createPlanFlow, type PlanFlow } from '../plan/flow';
import { confirmFileClose, type SaveChangesPrompt } from '../files/close';
import { fileName } from '../files/paths';
import { createTabParams, type TabParams } from '../params/asker';
import { PARAMS_PROMPT_MAX } from '../params/fields';
import { createParamMemory, type ConnectionParamValues } from '../params/memory';
import type { ParamsPrompt } from '../params/prompt';
import type { ParamDraft } from '../params/values';
import type { CloseChoice, ClosePrompt } from './close-prompt';
import { createDraftSaver } from './drafts';
import { markerAt, markersFromMessages, updateMarkers } from './error-markers';
import { createResultViews, type ResultViews } from './result-views';
import { createRunFlow, currentStatement, type RunFlow, type RunOptions, type RunOutcome } from './run';
import { createRunTracker, type RunState, type StatementMessage } from './run-events';
import type { SchemaCache } from './schema-provider';
import { createTabSession, type TabSession } from './session';

// One query tab's state (WP 2.3 item 1). It outlives the tab's component, which mounts only while the tab is on
// screen, so text, runs and results carry on in the background; it is disposed when the tab closes.

export interface QueryTabPayload {
  /** Editor share of the split, in percent. */
  split: number;
  orientation: 'vertical' | 'horizontal';
  /** The saved query this tab edits (WP 2.3 item 8). */
  savedQueryId: string | null;
  /** The text of a closed tab, so "Reopen closed tab" brings it back after its draft is deleted. */
  closedText?: string;
  /** The SQL file this tab edits (database 1.x §6.2); a tab has at most one backing, this or `savedQueryId`. */
  file?: QueryFile;
  /** The tab's remembered parameter values (WP 5.13), most recent last; secret-looking names are never here. */
  params?: Record<string, ParamDraft>;
  /** Open result views (WP 5.15), each with the state its feature keeps; read through result-views.ts only. */
  resultViews?: Record<string, unknown>;
  /** The N of an untitled tab's "Query N", so its title follows the interface language (WP 5.22). */
  number?: number;
}

/** The payload of a tab given a name of its own (renamed, saved): its title no longer follows the language. */
export function named(payload: QueryTabPayload): QueryTabPayload {
  const rest = { ...payload };
  delete rest.number;
  return rest;
}

export const DEFAULT_PAYLOAD: QueryTabPayload = { split: 50, orientation: 'vertical', savedQueryId: null };

/**
 * What a hand-off said when it opened the tab (database.openSqlWithPlan, database.openSqlAtError): its banner, shown
 * until closed. Never saved: a restored tab is an ordinary one.
 */
export interface HandoffNote {
  mode: 'plan' | 'atError';
  /** How many values the sender couldn't fill in: their placeholders stay in the SQL. */
  unfilled: number;
  /** How many values were filled in as the parameters' values (WP 5.13): Run asks for them, prefilled. */
  seeded?: number;
  /** A plan's values the core filled into the SQL (13.20f): the statement the plan shows is exactly the tab's. */
  filled?: number;
  /** Why a plan's values weren't filled into the SQL, when the core said. */
  reason?: CodeInlineReason;
  /** An error marker shows where the statement failed. */
  marked: boolean;
}

export interface QueryTabDeps {
  ctx: FeatureContext;
  settings: ReturnType<typeof useSettingsStore>;
  connections: ReturnType<typeof useConnectionsStore>;
  schema: SchemaCache;
  closePrompt: ClosePrompt;
  /** The values dialog, and each connection's last values, shared by the window's tabs (WP 5.13). */
  paramsPrompt: ParamsPrompt;
  paramValues: ConnectionParamValues;
  /** File tabs (database 1.x §6): the close question, and recent files and the last folder after an open or save. */
  files: { prompt: SaveChangesPrompt; remember(path: string): void };
}

export interface QueryTab {
  readonly id: string;
  readonly connectionId: string;
  /** Resolves once the draft has loaded. */
  readonly ready: Promise<void>;
  readonly loaded: ShallowRef<boolean>;
  readonly text: ShallowRef<string>;
  /** As the editor last reported them. */
  readonly cursor: ShallowRef<number>;
  readonly selection: ShallowRef<{ from: number; to: number } | null>;
  readonly editor: ShallowRef<SqlEditorApi | null>;
  /** Whether a run is in progress (WP 2.3 item 3). */
  readonly running: ShallowRef<boolean>;
  /** The last run's progress, messages and results. */
  readonly run: ShallowRef<RunState | null>;
  readonly failure: RunFlow['failure'];
  readonly pinned: RunFlow['pinned'];
  readonly flow: RunFlow;
  readonly views: RunFlow['views'];
  /** The visual plan (WP 5.9): the Plan sub-tab's state, and the flow that fills it. */
  readonly plan: PlanFlow['state'];
  readonly planFlow: PlanFlow;
  /** Sub-tabs other features contribute (WP 5.15), with their state in the payload. */
  readonly resultViews: ResultViews;
  /** Markers for errors with a position (WP 2.3 item 5). */
  readonly errorMarkers: ShallowRef<ErrorMarker[]>;
  /** The banner of the hand-off that opened the tab, until it closes. */
  readonly handoff: ShallowRef<HandoffNote | null>;
  /** Its parameters: what the values dialog asks for before a run, and what it remembers (WP 5.13). */
  readonly params: TabParams;
  /** Autocomplete for the session's database and schema (WP 2.3 item 10). */
  readonly schemaProvider: SchemaProvider;
  /** The SQL file behind the tab, if any (database 1.x §6). */
  readonly file: FileBacking;
  /**
   * Asks before closing a modified file, then before closing with pending result edits or mid-transaction; false
   * keeps the tab open (WP 2.3 item 6, database 1.x §6.1).
   */
  canClose(title: string): Promise<boolean>;
  /** Whether canClose would ask anything now. */
  closeAsks(): boolean;
  /** Whether settleForQuit would ask anything now: pending result edits, or an open transaction. */
  quitAsks(): boolean;
  /**
   * Before the app quits, which ends the session: asks about pending result edits (hunt 5 F12), then how to end an open
   * transaction, and ends it as chosen (hunt 8 F1); true when the caller may go on.
   */
  settleForQuit(title: string): Promise<boolean>;
  /** Shows a statement's error (or the statement) in the editor. */
  jumpToMessage(message: StatementMessage): void;
  /** An editor `run` event. */
  runEvent(event: RunEvent, options?: RunOptions): Promise<RunOutcome>;
  readonly session: TabSession['state'];
  readonly sessionHandle: TabSession;
  readonly deps: QueryTabDeps;
  dialect(): SqlDialect;
  payload(): QueryTabPayload;
  setText(text: string): void;
  /** Markers that come from outside the tab's runs (a hand-off's failing statement); they clear on edit, as its own do. */
  setOutsideMarkers(markers: ErrorMarker[]): void;
  setCursor(event: CursorChangeEvent): void;
  /**
   * Called by the tab component when its editor mounts (or with null when it unmounts). On unmount the tab keeps the
   * editor's AI marks (WP 5.17), so its runs still go with origin `ai`, and the next editor restores them.
   */
  attachEditor(api: SqlEditorApi | null): void;
  /** Focuses the editor: now when it has mounted, else as soon as it mounts (a new tab is for typing SQL). */
  focusEditor(): void;
  /** The AI marks kept while the editor is unmounted, for the next one to restore on mount; null when none. */
  aiMarks(): AiMarksSnapshot | null;
  /** Whether [from, to) holds AI text: the editor's marks, or the kept ones while it is unmounted. */
  aiTextIn(from: number, to: number): boolean;
  setSplit(split: number): void;
  setOrientation(orientation: QueryTabPayload['orientation']): void;
  flushDraft(): Promise<void>;
  /** Stops listening and saves what is pending; `closing` also deletes the draft and closes the session. */
  dispose(closing: boolean): Promise<void>;
}

/**
 * Whether kept marks touch [from, to) of `text`. Over text that changed since they were kept, any mark counts for the
 * whole text, as the editor's restore does: it asks more, never less.
 */
export function keptAiTextIn(kept: AiMarksSnapshot | null, text: string, from: number, to: number): boolean {
  if (!kept || kept.ranges.length === 0) return false;
  if (kept.text !== text) return true;
  const [start, end] = from <= to ? [from, to] : [to, from];
  return kept.ranges.some(([markFrom, markTo]) => markFrom < end && markTo > start);
}

export function createQueryTab(tab: TabState, deps: QueryTabDeps, initialText?: string): QueryTab {
  const { ctx, connections } = deps;
  const id = tab.id;
  const connectionId = tab.connectionId ?? '';
  const core = ctx.core;
  const scope = effectScope(true);
  const text = shallowRef(initialText ?? '');
  const cursor = shallowRef(0);
  const selection = shallowRef<{ from: number; to: number } | null>(null);
  const editor = shallowRef<SqlEditorApi | null>(null);
  /** The editor's AI marks while it is unmounted (WP 5.17). */
  let keptMarks: AiMarksSnapshot | null = null;
  let focusOnAttach = false;
  const aiTextIn = (from: number, to: number): boolean =>
    editor.value ? editor.value.aiTextIn(from, to) : keptAiTextIn(keptMarks, text.value, from, to);
  const loaded = shallowRef(false);
  const running = shallowRef(false);
  const session = createTabSession(core, connectionId, id);
  const tracker = createRunTracker(core);
  const errorMarkers = shallowRef<ErrorMarker[]>([]);
  const handoff = shallowRef<HandoffNote | null>(null);
  /** How to end an open transaction when the tab closes, as the user chose. */
  let closeTransaction: Exclude<CloseChoice, 'cancel'> | null = null;
  let markerRun: string | null = null;
  tracker.onStatementFinished((message, state) => {
    if (markerRun !== state.runId) {
      markerRun = state.runId;
      errorMarkers.value = [];
    }
    const added = markersFromMessages([message], text.value);
    if (added.length > 0) errorMarkers.value = [...errorMarkers.value, ...added];
  });
  const schemaProvider = deps.schema.provider(connectionId, () => ({
    database: session.state.value?.database ?? null,
    schema: session.state.value?.schema ?? null,
  }));
  const dialect = (): SqlDialect => dialectOf(connections.byId(connectionId)?.engine);
  const flow = createRunFlow({
    core,
    services: ctx.services,
    settings: deps.settings,
    connectionId,
    sessionKey: session.key,
    tracker,
    running,
    text: () => text.value,
    cursor: () => cursor.value,
    selection: () => selection.value,
    dialect,
    beforeReplace: (resultIds) => settlePendingEdits(ctx, id, showResult, resultIds),
    askParams: (sql) => params.ask(sql),
    aiTextIn,
  });
  const showResult = (resultId: string): void => flow.select(resultId);
  const planFlow = createPlanFlow({
    ctx,
    connectionId,
    sessionKey: session.key,
    running,
    flow,
    statement: () => currentStatement(text.value, selection.value, cursor.value, dialect()),
    dialect,
    capabilities: () => connections.infos[connectionId]?.capabilities ?? null,
    mark(offset, message) {
      const marker = markerAt(text.value, offset, message);
      errorMarkers.value = marker ? [marker] : [];
    },
    aiTextIn,
  });
  /** A restored cursor and selection waiting for the editor. */
  let restore: { cursor: number; selection: { from: number; to: number } | null } | null = null;

  const payload = (): QueryTabPayload => {
    const current = ctx.tabs.find((t) => t.id === id)?.payload;
    return { ...DEFAULT_PAYLOAD, ...(current as Partial<QueryTabPayload> | undefined) };
  };
  const patchPayload = (patch: Partial<QueryTabPayload>): void => {
    const next: Partial<QueryTabPayload> = { ...payload(), ...patch };
    if (patch.closedText === undefined) delete next.closedText;
    ctx.tabs.update(id, { payload: next });
  };
  const resultViews = createResultViews({
    tabId: id,
    connectionId,
    flow,
    run: tracker.state,
    payload,
    patchPayload,
  });
  const params = createTabParams({
    prompt: deps.paramsPrompt,
    memory: createParamMemory({
      connectionId,
      payload,
      patchPayload,
      connection: deps.paramValues,
    }),
    styles: () => deps.settings.get('query.parameterStyles'),
    dialect,
    tooMany: (count) =>
      suiteError('INVALID_INPUT', ctx.i18n.t('query.params.tooMany', { n: count, max: PARAMS_PROMPT_MAX })),
  });

  const snapshot = (): Draft => ({
    tabId: id,
    content: text.value,
    cursor: restore?.cursor ?? cursor.value,
    selection: restore ? restore.selection : selection.value,
    updatedAt: new Date().toISOString(),
  });
  const saver = createDraftSaver({
    save: async (draft) => {
      await core.drafts.save({ draft });
    },
    snapshot,
  });

  function setText(value: string): void {
    if (value === text.value) return;
    errorMarkers.value = updateMarkers(errorMarkers.value, text.value, value);
    text.value = value;
    saver.schedule();
  }

  /** Closing mid-transaction asks to commit or roll back, unless the setting says not to. */
  const transactionAsks = (): boolean => {
    const transaction = session.state.value?.transaction;
    return (
      (transaction === 'active' || transaction === 'failed') &&
      deps.settings.get('query.confirmCloseWithTransaction')
    );
  };

  const file = createFileBacking({
    ctx,
    text,
    setText,
    file: () => payload().file,
    setFile: (value) => patchPayload({ file: value }),
    remember: (path) => deps.files.remember(path),
  });

  async function load(): Promise<void> {
    if (initialText !== undefined) {
      saver.schedule();
      void saver.flush();
      // The tab isn't in the workspace yet: its own payload says whether it opened a file.
      if ((tab.payload as Partial<QueryTabPayload> | undefined)?.file) file.opened(initialText);
    } else {
      const draft = await core.drafts.get({ tabId: id }).catch(() => null);
      const closedText = payload().closedText;
      if (draft) {
        text.value = draft.content;
        restore = { cursor: draft.cursor, selection: draft.selection };
      } else if (closedText !== undefined) {
        text.value = closedText;
        saver.schedule();
      }
      if (closedText !== undefined) patchPayload({});
      // A file tab after a restart or Reopen closed tab: its text against the disk (§6.3's restore table). A file
      // that can't be read now keeps the payload's "modified" until the next check.
      if (payload().file) {
        const before = text.value;
        await file.restore(draft?.content ?? closedText ?? null).catch(() => undefined);
        // Reloaded from disk: the draft's cursor belongs to other text.
        if (text.value !== before) restore = null;
      }
    }
    loaded.value = true;
  }

  function applyRestore(): void {
    const api = editor.value;
    if (!api || !restore) return;
    const { cursor: head, selection: range } = restore;
    restore = null;
    if (range) api.revealRange(head === range.from ? range.to : range.from, head);
    else api.setCursor(head);
  }

  // The session needs an open connection: read it whenever the connection becomes ready.
  scope.run(() => {
    watch(
      () => connections.states[connectionId]?.state,
      (state) => {
        if (state === 'ready') void session.refresh().catch(() => undefined);
      },
      { immediate: true },
    );
  });

  const onPageHide = (): void => void saver.flush();
  if (typeof window !== 'undefined') window.addEventListener('pagehide', onPageHide);

  const ready = load();

  return {
    id,
    connectionId,
    ready,
    loaded,
    text,
    cursor,
    selection,
    editor,
    running,
    run: tracker.state,
    failure: flow.failure,
    pinned: flow.pinned,
    flow,
    views: flow.views,
    plan: planFlow.state,
    planFlow,
    resultViews,
    errorMarkers,
    handoff,
    params,
    schemaProvider,
    file,
    async canClose(title) {
      const backing = file.current();
      if (!(await confirmFileClose(deps.files.prompt, file, backing ? fileName(backing.path) : title)))
        return false;
      if (!(await settlePendingEdits(ctx, id, showResult))) return false;
      if (!transactionAsks()) return true;
      const choice = await deps.closePrompt.ask({ tabTitle: title, quitting: false });
      if (choice === 'cancel') return false;
      closeTransaction = choice;
      return true;
    },
    closeAsks: () =>
      (file.current() !== null && file.modified.value) || pendingResults(id).length > 0 || transactionAsks(),
    quitAsks: () => pendingResults(id).length > 0 || transactionAsks(),
    async settleForQuit(title) {
      if (!(await settlePendingEdits(ctx, id, showResult))) return false;
      if (!transactionAsks()) return true;
      const choice = await deps.closePrompt.ask({ tabTitle: title, quitting: true });
      if (choice === 'cancel') return false;
      // The tab comes back on the next start; its session doesn't. Closing it ends the transaction as chosen.
      await session.close(choice);
      return true;
    },
    jumpToMessage(message) {
      const marker = markersFromMessages([message], text.value)[0];
      if (marker) editor.value?.revealRange(marker.from, marker.to);
      else editor.value?.revealRange(message.from, message.to);
      // Focus after the reveal has rendered, so the selection change doesn't land inside the editor's update.
      setTimeout(() => editor.value?.focus(), 0);
    },
    runEvent: (event, options) => flow.run(event.sql, event.sqlOffset, options),
    session: session.state,
    sessionHandle: session,
    deps,
    dialect,
    payload,
    setText,
    setOutsideMarkers(markers) {
      errorMarkers.value = markers;
    },
    setCursor(event) {
      restore = null;
      cursor.value = event.offset;
      selection.value = event.selection;
      saver.schedule();
    },
    attachEditor(api) {
      if (api === null && editor.value) keptMarks = editor.value.aiMarks();
      else if (api !== null) keptMarks = null;
      editor.value = api;
      // The editor creates its view when it mounts; restore once it has.
      if (api) void nextTick(applyRestore);
      if (api && focusOnAttach) {
        focusOnAttach = false;
        setTimeout(() => api.focus(), 0);
      }
    },
    focusEditor() {
      if (editor.value) setTimeout(() => editor.value?.focus(), 0);
      else focusOnAttach = true;
    },
    aiMarks: () => keptMarks,
    aiTextIn,
    setSplit: (split) => patchPayload({ split }),
    setOrientation: (orientation) => patchPayload({ orientation }),
    flushDraft: () => saver.flush(),
    async dispose(closing) {
      scope.stop();
      planFlow.dispose();
      resultViews.dispose();
      session.dispose();
      tracker.dispose();
      if (typeof window !== 'undefined') window.removeEventListener('pagehide', onPageHide);
      saver.dispose();
      file.dispose();
      disposePendingPrompt(id);
      if (!closing) {
        await saver.flush();
        return;
      }
      // Kept in the closed tab's payload for "Reopen closed tab".
      patchPayload({ closedText: text.value });
      await flow.cancel().catch(() => undefined);
      await Promise.allSettled([
        core.drafts.delete({ tabId: id }),
        session.close(closeTransaction ?? undefined),
        flow.closeAll(),
      ]);
    },
  };
}
