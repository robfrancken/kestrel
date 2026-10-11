import type { Draft, TabState } from '@suite/contracts';
import type { CursorChangeEvent, RunEvent, SqlEditorApi } from '@suite/sql-editor';
import type { SqlDialect } from '@suite/sql-tools';
import { effectScope, nextTick, shallowRef, watch, type ShallowRef } from 'vue';

import type { useConnectionsStore } from '../../../../../shell/stores/connections';
import type { useSettingsStore } from '../../../../../shell/stores/settings';
import type { FeatureContext } from '../../../../../shell/types';
import { createDraftSaver } from './drafts';
import { createRunFlow, type RunFlow, type RunOptions, type RunOutcome } from './run';
import { createRunTracker, type RunState, type StatementMessage } from './run-events';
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
}

export const DEFAULT_PAYLOAD: QueryTabPayload = { split: 50, orientation: 'vertical', savedQueryId: null };

export interface QueryTabDeps {
  ctx: FeatureContext;
  settings: ReturnType<typeof useSettingsStore>;
  connections: ReturnType<typeof useConnectionsStore>;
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
  setCursor(event: CursorChangeEvent): void;
  /** Called by the tab component when its editor mounts (or with null when it unmounts). */
  attachEditor(api: SqlEditorApi | null): void;
  setSplit(split: number): void;
  setOrientation(orientation: QueryTabPayload['orientation']): void;
  flushDraft(): Promise<void>;
  /** Stops listening and saves what is pending; `closing` also deletes the draft and closes the session. */
  dispose(closing: boolean): Promise<void>;
}

export function dialectOf(engine: string | null | undefined): SqlDialect {
  return engine === 'postgres' || engine === 'mysql' || engine === 'mariadb' || engine === 'sqlite'
    ? engine
    : 'generic';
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
  const loaded = shallowRef(false);
  const running = shallowRef(false);
  const session = createTabSession(core, connectionId, id);
  const tracker = createRunTracker(core);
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
    dialect: () => dialectOf(connections.byId(connectionId)?.engine),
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

  async function load(): Promise<void> {
    if (initialText !== undefined) {
      saver.schedule();
      void saver.flush();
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
    jumpToMessage(message) {
      const offset = message.error?.position?.offset;
      if (offset === undefined) editor.value?.revealRange(message.from, message.to);
      else editor.value?.revealRange(offset, offset);
      editor.value?.focus();
    },
    runEvent: (event, options) => flow.run(event.sql, event.sqlOffset, options),
    session: session.state,
    sessionHandle: session,
    deps,
    dialect: () => dialectOf(connections.byId(connectionId)?.engine),
    payload,
    setText(value) {
      if (value === text.value) return;
      text.value = value;
      saver.schedule();
    },
    setCursor(event) {
      restore = null;
      cursor.value = event.offset;
      selection.value = event.selection;
      saver.schedule();
    },
    attachEditor(api) {
      editor.value = api;
      // The editor creates its view when it mounts; restore once it has.
      if (api) void nextTick(applyRestore);
    },
    setSplit: (split) => patchPayload({ split }),
    setOrientation: (orientation) => patchPayload({ orientation }),
    flushDraft: () => saver.flush(),
    async dispose(closing) {
      scope.stop();
      session.dispose();
      tracker.dispose();
      if (typeof window !== 'undefined') window.removeEventListener('pagehide', onPageHide);
      saver.dispose();
      if (!closing) {
        await saver.flush();
        return;
      }
      // Kept in the closed tab's payload for "Reopen closed tab".
      patchPayload({ closedText: text.value });
      await flow.cancel().catch(() => undefined);
      await Promise.allSettled([core.drafts.delete({ tabId: id }), session.close(), flow.closeAll()]);
    },
  };
}
