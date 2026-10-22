import { computed, shallowRef, type ShallowRef } from 'vue';

import { isResultViewId, type ResultViewHost, type ResultViewSource } from '#app/shell/types';
import type { RunFlow } from './run';
import type { RunState } from './run-events';
import type { QueryTabPayload } from './tab-controller';

// The result views a query tab hosts (WP 5.15 plan §2.4): sub-tabs that other features contribute through
// `resultViews`, each with its state kept in the tab's payload under its id. The tab doesn't know which views exist;
// its results area renders the registered ones and calls `retain` to drop the rest. A restored payload is read
// defensively: only own keys that are view ids, with state that fits, and the record is always rebuilt, never merged.

/** The most JSON one view keeps in the tab's payload, in UTF-8 bytes. */
export const RESULT_VIEW_STATE_MAX_BYTES = 16 * 1024;

/** A view's sub-tab id, as `flow.select` and the tab list know it. */
export const resultViewTab = (viewId: string): string => `view:${viewId}`;

export interface ResultViewsDeps {
  tabId: string;
  connectionId: string;
  flow: Pick<RunFlow, 'pinned' | 'active' | 'select' | 'viewOf'>;
  run: ShallowRef<RunState | null>;
  payload(): QueryTabPayload;
  patchPayload(patch: Partial<QueryTabPayload>): void;
}

export interface ResultViews {
  /** The open views' ids, in the order they were opened. */
  readonly open: ShallowRef<readonly string[]>;
  /** Opens (or shows) a view's sub-tab; `resultId` is the result whose toolbar asked, when the tab holds it. */
  show(viewId: string, resultId?: string): void;
  /** The view's host, made once per view while it is open. */
  hostFor(viewId: string): ResultViewHost;
  /** Drops the open views whose ids aren't in `viewIds`, from the payload too (writing only when one goes). */
  retain(viewIds: ReadonlySet<string>): void;
  /** Runs every open view's dispose callbacks once (the tab is going). */
  dispose(): void;
}

const bytes = (json: string): number => new TextEncoder().encode(json).length;

/** The payload's view states, read defensively: a plain object's own view-id keys whose JSON fits. */
function readStates(raw: unknown): Map<string, unknown> {
  const states = new Map<string, unknown>();
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return states;
  for (const [id, value] of Object.entries(raw)) {
    if (!isResultViewId(id)) continue;
    const json = JSON.stringify(value ?? null);
    if (bytes(json) <= RESULT_VIEW_STATE_MAX_BYTES) states.set(id, value ?? null);
  }
  return states;
}

export function createResultViews(deps: ResultViewsDeps): ResultViews {
  const { flow } = deps;
  const states = (): Map<string, unknown> => readStates(deps.payload().resultViews);
  const open = shallowRef<readonly string[]>([...states().keys()]);
  const hosts = new Map<string, ResultViewHost>();
  const openedFrom = new Map<string, ShallowRef<string | null>>();
  const disposers = new Map<string, (() => void)[]>();

  const write = (next: Map<string, unknown>): void => {
    open.value = [...next.keys()];
    deps.patchPayload({ resultViews: Object.fromEntries(next) });
  };
  const runDisposers = (viewId: string): void => {
    const callbacks = disposers.get(viewId) ?? [];
    disposers.delete(viewId);
    for (const callback of callbacks) callback();
  };

  const results = computed<readonly ResultViewSource[]>(() =>
    [...flow.pinned.value, ...(deps.run.value?.results ?? [])].map((entry) => {
      const view = flow.viewOf(entry);
      const info = view.info.value;
      return {
        id: entry.info.resultId,
        resultId: info.resultId,
        title: entry.title,
        pinned: entry.pinned,
        statementIndex: entry.info.statementIndex,
        columns: info.columns,
        complete: view.complete.value,
        rowCount: view.source.value.rowCount.value,
        truncated: info.truncated || entry.info.truncated,
      };
    }),
  );
  const holds = (resultId: string): boolean => results.value.some((r) => r.id === resultId);
  const savedQueryId = computed(() => deps.payload().savedQueryId);

  function close(viewId: string): void {
    const next = states();
    next.delete(viewId);
    write(next);
    hosts.delete(viewId);
    openedFrom.delete(viewId);
    if (flow.active.value === resultViewTab(viewId)) flow.select(results.value[0]?.id ?? 'messages');
    runDisposers(viewId);
  }

  function fromRef(viewId: string): ShallowRef<string | null> {
    let ref = openedFrom.get(viewId);
    if (!ref) {
      ref = shallowRef<string | null>(null);
      openedFrom.set(viewId, ref);
    }
    return ref;
  }

  return {
    open,
    show(viewId, resultId) {
      if (!isResultViewId(viewId)) return;
      const current = states();
      if (!current.has(viewId)) {
        current.set(viewId, null);
        write(current);
      }
      fromRef(viewId).value = resultId !== undefined && holds(resultId) ? resultId : null;
      flow.select(resultViewTab(viewId));
    },
    hostFor(viewId) {
      const existing = hosts.get(viewId);
      if (existing) return existing;
      const from = fromRef(viewId);
      const host: ResultViewHost = {
        tabId: deps.tabId,
        connectionId: deps.connectionId,
        results,
        openedFrom: computed(() => (from.value !== null && holds(from.value) ? from.value : null)),
        savedQueryId,
        state: () => states().get(viewId) ?? null,
        setState(value) {
          const json = JSON.stringify(value ?? null);
          if (bytes(json) > RESULT_VIEW_STATE_MAX_BYTES) return false;
          const next = states();
          next.set(viewId, JSON.parse(json) as unknown);
          write(next);
          return true;
        },
        close: () => close(viewId),
        onDispose(callback) {
          disposers.set(viewId, [...(disposers.get(viewId) ?? []), callback]);
        },
      };
      hosts.set(viewId, host);
      return host;
    },
    retain(viewIds) {
      const current = states();
      const kept = new Map([...current].filter(([id]) => viewIds.has(id)));
      if (kept.size === current.size) return;
      write(kept);
    },
    dispose() {
      for (const viewId of [...disposers.keys()]) runDisposers(viewId);
      hosts.clear();
    },
  };
}
