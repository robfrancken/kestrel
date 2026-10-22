import { SECRET_NAME_PATTERN } from '@suite/contracts';

import type { QueryTabPayload } from '../composables/tab-controller';
import { PARAM_TYPES, type ParamDraft } from './values';

// Remembered parameter values (WP 5.13, plan §2.4): the tab's in its payload, saved with the workspace and gone when
// the tab closes; the connection's last ones in uiState, as defaults for any of its tabs. A secret-looking name, or
// a value over REMEMBERED_TEXT_MAX characters, is kept in memory only while the tab is open.

export const TAB_KEYS_MAX = 100;
export const CONNECTION_KEYS_MAX = 200;
export const REMEMBERED_TEXT_MAX = 4096;

export interface ParamMemory {
  /** The draft to prefill: this session's, else the tab's, else the connection's. */
  recall(key: string): ParamDraft | undefined;
  /** After a run: kept for the tab and the connection. */
  remember(drafts: Record<string, ParamDraft>): void;
  /** From a hand-off or a history entry: kept for the tab only. */
  seed(drafts: Record<string, ParamDraft>): void;
}

/** Where the window keeps the app's UI state (uiState.get and .set). */
export interface UiStateAccess {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
}

/**
 * Each connection's last values, shared by every tab of the window so a new tab sees them at once, and kept in
 * uiState (`query.params:<connectionId>`) across restarts.
 */
export interface ConnectionParamValues {
  /** Loads the connection's values once; later calls get the same promise. */
  load(connectionId: string): Promise<void>;
  recall(connectionId: string, key: string): ParamDraft | undefined;
  remember(connectionId: string, fresh: Record<string, ParamDraft>): void;
}

export interface ParamMemoryDeps {
  connectionId: string;
  payload(): QueryTabPayload;
  patchPayload(patch: Partial<QueryTabPayload>): void;
  connection: ConnectionParamValues;
}

const isDraft = (value: unknown): value is ParamDraft => {
  if (typeof value !== 'object' || value === null) return false;
  const draft = value as Record<string, unknown>;
  return (
    typeof draft['text'] === 'string' &&
    typeof draft['isNull'] === 'boolean' &&
    PARAM_TYPES.includes(draft['type'] as ParamDraft['type'])
  );
};

/** Stored drafts, keeping only well-formed ones (the store is ours, but older versions wrote it too). */
function drafts(value: unknown): Map<string, ParamDraft> {
  const out = new Map<string, ParamDraft>();
  if (typeof value !== 'object' || value === null) return out;
  for (const [key, draft] of Object.entries(value)) if (isDraft(draft)) out.set(key, draft);
  return out;
}

const storable = (key: string, draft: ParamDraft): boolean =>
  !SECRET_NAME_PATTERN.test(key) && draft.text.length <= REMEMBERED_TEXT_MAX;

/** `stored` with `fresh` moved to the end (most recent last), cut to the last `max`. */
function merged(stored: Map<string, ParamDraft>, fresh: Record<string, ParamDraft>, max: number) {
  const next = new Map(stored);
  for (const [key, draft] of Object.entries(fresh)) {
    if (!storable(key, draft)) continue;
    next.delete(key);
    next.set(key, draft);
  }
  return new Map([...next].slice(-max));
}

export function createConnectionParamValues(uiState: UiStateAccess): ConnectionParamValues {
  const values = new Map<string, Map<string, ParamDraft>>();
  const loads = new Map<string, Promise<void>>();
  const uiKey = (connectionId: string): string => `query.params:${connectionId}`;
  const load = (connectionId: string): Promise<void> => {
    let loading = loads.get(connectionId);
    if (!loading) {
      loading = uiState
        .get(uiKey(connectionId))
        // A remember before the load arrives wins over what it loads.
        .then((value) => {
          values.set(connectionId, new Map([...drafts(value), ...(values.get(connectionId) ?? [])]));
        })
        .catch(() => undefined);
      loads.set(connectionId, loading);
    }
    return loading;
  };
  return {
    load,
    recall: (connectionId, key) => values.get(connectionId)?.get(key),
    remember(connectionId, fresh) {
      values.set(
        connectionId,
        merged(values.get(connectionId) ?? new Map<string, ParamDraft>(), fresh, CONNECTION_KEYS_MAX),
      );
      void load(connectionId)
        .then(() => uiState.set(uiKey(connectionId), Object.fromEntries(values.get(connectionId) ?? [])))
        .catch(() => undefined);
    },
  };
}

export function createParamMemory(deps: ParamMemoryDeps): ParamMemory {
  const session = new Map<string, ParamDraft>();
  void deps.connection.load(deps.connectionId);

  const keepInTab = (fresh: Record<string, ParamDraft>): void => {
    for (const [key, draft] of Object.entries(fresh)) session.set(key, draft);
    const tab = merged(drafts(deps.payload().params), fresh, TAB_KEYS_MAX);
    deps.patchPayload({ params: Object.fromEntries(tab) });
  };

  return {
    recall: (key) =>
      session.get(key) ??
      drafts(deps.payload().params).get(key) ??
      deps.connection.recall(deps.connectionId, key),
    remember(fresh) {
      keepInTab(fresh);
      deps.connection.remember(deps.connectionId, fresh);
    },
    seed: keepInTab,
  };
}
