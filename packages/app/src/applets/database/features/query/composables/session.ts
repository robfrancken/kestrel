import { toSuiteError, type SessionKey, type SessionState } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { shallowRef, type ShallowRef } from 'vue';

import { errorText } from '#app/shared/error-text';
import type { ToastService } from '#app/shell/types';

// The tab's session (WP 2.3 item 6, SQL-11): its database, schema and transaction state, followed through
// `session.state`, and the database/schema selector's lists.

export interface TabSession {
  readonly key: SessionKey;
  readonly state: ShallowRef<SessionState | null>;
  readonly databases: ShallowRef<string[]>;
  readonly schemas: ShallowRef<string[]>;
  /** Reads the state and the lists again (after the connection opens). */
  refresh(): Promise<void>;
  configure(change: { database?: string | null; schema?: string | null }): Promise<void>;
  /** Closes the session, committing or rolling back an open transaction when asked. */
  close(transaction?: 'commit' | 'rollback'): Promise<void>;
  dispose(): void;
}

/** Whether the session is inside a transaction (an aborted one included). */
export const inTransaction = (state: SessionState | null): boolean =>
  state?.transaction === 'active' || state?.transaction === 'failed';

export function createTabSession(core: CoreClient, connectionId: string, tabId: string): TabSession {
  const key: SessionKey = `tab:${tabId}`;
  const state = shallowRef<SessionState | null>(null);
  const databases = shallowRef<string[]>([]);
  const schemas = shallowRef<string[]>([]);

  const off = core.on('session.state', (event) => {
    if (event.connectionId !== connectionId || event.sessionKey !== key) return;
    const databaseChanged = event.database !== state.value?.database;
    state.value = event;
    if (databaseChanged) void loadSchemas();
  });

  async function loadSchemas(): Promise<void> {
    const database = state.value?.database ?? null;
    try {
      const list = await core.schema.schemas({ connectionId, database });
      schemas.value = list.filter((s) => !s.isSystem).map((s) => s.name);
    } catch {
      schemas.value = [];
    }
  }

  async function refresh(): Promise<void> {
    state.value = await core.sessions.state({ connectionId, sessionKey: key });
    const [list] = await Promise.all([
      core.schema.databases({ connectionId }).catch(() => [] as string[]),
      loadSchemas(),
    ]);
    databases.value = list;
  }

  return {
    key,
    state,
    databases,
    schemas,
    refresh,
    async configure(change) {
      state.value = await core.sessions.configure({ connectionId, sessionKey: key, ...change });
      await loadSchemas();
    },
    async close(transaction) {
      await core.sessions.close({ connectionId, sessionKey: key, ...(transaction ? { transaction } : {}) });
    },
    dispose: off,
  };
}

/**
 * Switches the session to `database`, as the toolbar's selector and `query.newTab { database }` do. A failure is a
 * toast, never a rejection: the tab stays on the database it had.
 */
export function switchDatabase(
  session: TabSession,
  database: string | null,
  notify: { toasts: ToastService; t: (key: string, params?: Record<string, unknown>) => string },
): Promise<void> {
  return session.configure({ database }).catch((error: unknown) => {
    notify.toasts.show({
      kind: 'error',
      title: notify.t('query.toolbar.databaseFailed'),
      reason: errorText(toSuiteError(error), notify),
    });
  });
}
