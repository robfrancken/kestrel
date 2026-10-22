import type {
  BoundedList,
  ServerLock,
  ServerProcess,
  ServerStatus,
  ServerVariable,
  SuiteError,
} from '@suite/contracts';
import { computed, effectScope, shallowRef, watch, type ComputedRef, type ShallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { createPoller, type Poller } from './poller';
import type { SessionSort } from './tree';

// One Server activity tab's state (WP 5.10 plan §2.9). It outlives the tab's component, which mounts only while the
// tab is on screen. Only the view on screen loads (§2.4): Sessions reads the list, Locks the locks, Server the status;
// variables load when the Server view opens and on a manual refresh, never on the timer. The status is read with the
// list on open and on a manual refresh, for the line that names what limits the list. An answer older than the newest
// asked for is dropped.

export type ActivityView = 'sessions' | 'locks' | 'server';
export type RefreshSeconds = 0 | 2 | 5 | 10;

export interface ServerActivityPayload {
  view: ActivityView;
  refreshSeconds: RefreshSeconds;
  hideIdle: boolean;
  hideBackground: boolean;
  hideOwn: boolean;
}

export const DEFAULT_PAYLOAD: ServerActivityPayload = {
  view: 'sessions',
  refreshSeconds: 0,
  hideIdle: true,
  hideBackground: true,
  hideOwn: false,
};

export const REFRESH_CHOICES: readonly RefreshSeconds[] = [0, 2, 5, 10];

export interface ActivityTab {
  readonly tabId: string;
  readonly connectionId: string;
  readonly payload: ShallowRef<ServerActivityPayload>;
  readonly sessions: ShallowRef<BoundedList<ServerProcess> | null>;
  readonly locks: ShallowRef<BoundedList<ServerLock> | null>;
  readonly status: ShallowRef<ServerStatus | null>;
  readonly variables: ShallowRef<ServerVariable[] | null>;
  readonly variablesKind: ShallowRef<'variables' | 'status'>;
  readonly variablesError: ShallowRef<SuiteError | null>;
  readonly selectedId: ShallowRef<string | null>;
  readonly selected: ComputedRef<ServerProcess | null>;
  readonly search: ShallowRef<string>;
  readonly variablesSearch: ShallowRef<string>;
  readonly onlyWaiting: ShallowRef<boolean>;
  readonly sort: ShallowRef<SessionSort>;
  readonly collapsed: ShallowRef<ReadonlySet<string>>;
  readonly poller: Poller;
  /** A refresh the user asked for: the view's data, and the status (Sessions) or the variables (Server) too. */
  refresh(): Promise<void>;
  update(patch: Partial<ServerActivityPayload>): void;
  setVariablesKind(kind: 'variables' | 'status'): void;
  dispose(): void;
}

export interface ActivityTabDeps {
  ctx: Pick<FeatureContext, 'core' | 'context' | 'tabs'>;
  tabId: string;
  connectionId: string;
  payload: ServerActivityPayload;
}

export function createActivityTab(deps: ActivityTabDeps): ActivityTab {
  const { ctx, tabId, connectionId } = deps;
  const scope = effectScope(true);
  const payload = shallowRef<ServerActivityPayload>({ ...DEFAULT_PAYLOAD, ...deps.payload });
  const sessions = shallowRef<BoundedList<ServerProcess> | null>(null);
  const locks = shallowRef<BoundedList<ServerLock> | null>(null);
  const status = shallowRef<ServerStatus | null>(null);
  const variables = shallowRef<ServerVariable[] | null>(null);
  const variablesKind = shallowRef<'variables' | 'status'>('variables');
  const variablesError = shallowRef<SuiteError | null>(null);
  const selectedId = shallowRef<string | null>(null);
  const search = shallowRef('');
  const variablesSearch = shallowRef('');
  const onlyWaiting = shallowRef(false);
  const sort = shallowRef<SessionSort>({ column: 'duration', direction: 'desc' });
  const collapsed = shallowRef<ReadonlySet<string>>(new Set());
  let asked = 0;
  /** A manual refresh asked for the status (or the variables) along with the view's data. */
  let full = true;
  /** What the last load started was for: a view change while it ran needs one more. */
  let loadedFor = '';
  const loadKey = (p: ServerActivityPayload): string => `${p.view}:${p.hideIdle}`;

  async function loadVariables(): Promise<void> {
    const kind = variablesKind.value;
    try {
      const found = await ctx.core.activity.variables({ connectionId, kind });
      if (kind === variablesKind.value) variables.value = found;
      variablesError.value = null;
    } catch (cause) {
      variablesError.value = cause as SuiteError;
    }
  }

  async function load(signal: AbortSignal): Promise<void> {
    const ticket = ++asked;
    loadedFor = loadKey(payload.value);
    const withStatus = full || status.value === null;
    full = false;
    const fresh = (): boolean => ticket === asked;
    switch (payload.value.view) {
      case 'sessions': {
        const [list, summary] = await Promise.all([
          ctx.core.activity.list({ connectionId, includeIdle: !payload.value.hideIdle }, { signal }),
          withStatus ? ctx.core.activity.status({ connectionId }, { signal }) : Promise.resolve(null),
        ]);
        if (!fresh()) return;
        sessions.value = list;
        if (summary) status.value = summary;
        return;
      }
      case 'locks': {
        const found = await ctx.core.activity.locks({ connectionId }, { signal });
        if (fresh()) locks.value = found;
        return;
      }
      case 'server': {
        const summary = await ctx.core.activity.status({ connectionId }, { signal });
        if (fresh()) status.value = summary;
        return;
      }
    }
  }

  const visible = (): boolean =>
    ctx.context.get('tab.id') === tabId &&
    ctx.context.get('applet.id') === 'database' &&
    (typeof document === 'undefined' || !document.hidden);

  const poller = createPoller({
    load,
    intervalMs: () => payload.value.refreshSeconds * 1000,
    active: visible,
  });

  const onVisibility = (): void => poller.reschedule();
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
  scope.run(() => {
    watch(
      () => [ctx.context.get('tab.id'), ctx.context.get('applet.id')],
      () => poller.reschedule(),
    );
  });

  async function refresh(): Promise<void> {
    full = true;
    await Promise.all([poller.refresh(), payload.value.view === 'server' ? loadVariables() : null]);
  }

  function update(patch: Partial<ServerActivityPayload>): void {
    const previous = payload.value;
    const next = { ...previous, ...patch };
    payload.value = next;
    ctx.tabs.update(tabId, { payload: next });
    if (loadKey(next) !== loadKey(previous)) {
      // A load still running for the old view is joined; then the new view loads.
      void poller.refresh().then(() => {
        if (loadedFor !== loadKey(payload.value)) void poller.refresh();
      });
      if (next.view === 'server' && variables.value === null) void loadVariables();
    } else poller.reschedule();
  }

  return {
    tabId,
    connectionId,
    payload,
    sessions,
    locks,
    status,
    variables,
    variablesKind,
    variablesError,
    selectedId,
    selected: computed(
      () => sessions.value?.items.find((process) => process.id === selectedId.value) ?? null,
    ),
    search,
    variablesSearch,
    onlyWaiting,
    sort,
    collapsed,
    poller,
    refresh,
    update,
    setVariablesKind(kind) {
      variablesKind.value = kind;
      variables.value = null;
      void loadVariables();
    },
    dispose() {
      poller.dispose();
      scope.stop();
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
