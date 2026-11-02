import type { DriverCapabilities, SuiteError, ObjectRef, SchemaInfo, SchemaNode } from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, ref, shallowRef, watch } from 'vue';

import { createLatestSearch } from '#app/shared/composables/latest-search';
import type { Failure } from '#app/shared/failure';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import type { FeatureContext } from '#app/shell/types';
import { scopesToLoad } from '../composables/filter';
import { affectedScopes, type Invalidation } from '../composables/invalidation';
import { versionLabel } from '../composables/version-label';
import { groupId, objectId, scopeKey } from '../composables/tree-model';

// The explorer's state for the active connection (WP 2.1). The top level is a list of scopes: the visible schemas
// of the chosen database where the engine has schemas, the databases where it has several but no schemas, or the
// one database otherwise. Objects load per scope (schema.objects) and live in shallowRefs (spec 03 §12).

/** A schema or a database: what schema.objects lists one at a time. */
export interface Scope {
  key: string;
  database: string | null;
  schema: string | null;
  /** 'root': the only database of a single-database engine; its groups are the top level. */
  kind: 'schema' | 'database' | 'root';
  label: string;
  isSystem: boolean;
}

export { scopeKey };

export const schemasKey = (connectionId: string, database: string | null): string =>
  `explorer.schemas:${connectionId}:${database ?? ''}`;

const message = (error: unknown): SuiteError =>
  error && typeof error === 'object' && 'code' in error && 'message' in error
    ? (error as SuiteError)
    : { code: 'INTERNAL', message: error instanceof Error ? error.message : String(error), retryable: false };

export const useExplorerStore = defineStore('explorer', () => {
  const workspace = useWorkspaceStore();
  const connections = useConnectionsStore();
  let ctx: FeatureContext | null = null;

  const connectionId = ref<string | null>(null);
  const database = ref<string | null>(null);
  const databases = shallowRef<readonly string[]>([]);
  const schemas = shallowRef<readonly SchemaInfo[]>([]);
  /** null: every schema that isn't a system schema. */
  const visibleSchemas = shallowRef<readonly string[] | null>(null);
  const objects = shallowRef<ReadonlyMap<string, readonly SchemaNode[]>>(new Map());
  const loading = shallowRef<ReadonlySet<string>>(new Set());
  const errors = shallowRef<ReadonlyMap<string, SuiteError>>(new Map());
  /** Node open state, by node id; nodes not listed use their default. */
  const open = shallowRef<ReadonlyMap<string, boolean>>(new Map());
  const selected = ref<string | null>(null);
  /** The multi-selection (Mod+click, Shift+click): object row ids, in tree order; empty when one row is selected. */
  const marked = ref<string[]>([]);
  const switcherOpen = ref(false);
  const topError = shallowRef<SuiteError | null>(null);
  /** An action on the tree that failed (switching database, a menu entry), for the panel's ErrorDialog. */
  const failure = shallowRef<Failure | null>(null);
  /** The filter box's text. */
  const filter = ref('');
  /** schema.search hits in big schemas: scope key → name → highlights. */
  const searchHits = shallowRef<ReadonlyMap<string, ReadonlyMap<string, number[]>>>(new Map());
  /** Bumped by every top-level load, so a stale load never overwrites a newer one. */
  let generation = 0;

  const info = computed(() => (connectionId.value ? (connections.infos[connectionId.value] ?? null) : null));
  const capabilities = computed<DriverCapabilities | null>(() => info.value?.capabilities ?? null);
  const config = computed(() => connections.byId(connectionId.value));
  /** Each engine's display name, from drivers.list, for the header's server version. */
  const engineNames = shallowRef<ReadonlyMap<string, string>>(new Map());
  const serverVersion = computed(() =>
    info.value
      ? versionLabel(info.value.serverVersion, engineNames.value.get(info.value.engine) ?? null)
      : '',
  );
  const tabSet = (): { database: string | null; schema: string | null } | null =>
    workspace.connections.find((c) => c.connectionId === connectionId.value) ?? null;

  const scopes = computed<Scope[]>(() => {
    const caps = capabilities.value;
    if (!caps || connectionId.value === null) return [];
    if (caps.schemas) {
      const visible = visibleSchemas.value;
      return schemas.value
        .filter((s) => (visible ? visible.includes(s.name) : !s.isSystem))
        .map((s) => ({
          key: scopeKey(database.value, s.name),
          database: database.value,
          schema: s.name,
          kind: 'schema' as const,
          label: s.name,
          isSystem: s.isSystem,
        }))
        .sort((a, b) => a.label.localeCompare(b.label));
    }
    if (caps.multipleDatabases)
      return databases.value.map((name) => ({
        key: scopeKey(name, null),
        database: name,
        schema: null,
        kind: 'database' as const,
        label: name,
        isSystem: false,
      }));
    return [
      {
        key: scopeKey(database.value, null),
        database: database.value,
        schema: null,
        kind: 'root',
        label: database.value ?? '',
        isSystem: false,
      },
    ];
  });

  function core(): FeatureContext['core'] {
    if (!ctx) throw new Error('The explorer store is not bound to the shell');
    return ctx.core;
  }

  function setOpen(id: string, value: boolean): void {
    const next = new Map(open.value);
    next.set(id, value);
    open.value = next;
  }

  function isOpen(id: string, fallback: boolean): boolean {
    return open.value.get(id) ?? fallback;
  }

  function reset(): void {
    generation++;
    databases.value = [];
    schemas.value = [];
    visibleSchemas.value = null;
    objects.value = new Map();
    loading.value = new Set();
    errors.value = new Map();
    open.value = new Map();
    selected.value = null;
    marked.value = [];
    topError.value = null;
    searchHits.value = new Map();
  }

  async function loadDatabases(): Promise<void> {
    const id = connectionId.value;
    if (id === null || !capabilities.value?.multipleDatabases) return;
    const list = await core().schema.databases({ connectionId: id });
    if (connectionId.value === id) databases.value = [...list].sort((a, b) => a.localeCompare(b));
  }

  /** Loads one scope's objects (lazily, on first expand, and again on invalidation). */
  async function loadScope(key: string): Promise<void> {
    const id = connectionId.value;
    const scope = scopes.value.find((s) => s.key === key);
    if (id === null || !scope) return;
    const started = generation;
    loading.value = new Set([...loading.value, key]);
    try {
      const nodes = await core().schema.objects({
        connectionId: id,
        database: scope.database,
        schema: scope.schema,
      });
      if (started !== generation) return;
      const next = new Map(objects.value);
      next.set(key, Object.freeze(nodes));
      objects.value = next;
      const rest = new Map(errors.value);
      rest.delete(key);
      errors.value = rest;
    } catch (error) {
      if (started !== generation) return;
      errors.value = new Map([...errors.value, [key, message(error)]]);
    } finally {
      if (started === generation) {
        const rest = new Set(loading.value);
        rest.delete(key);
        loading.value = rest;
      }
    }
  }

  function expandScope(key: string): void {
    setOpen(key, true);
    if (!objects.value.has(key) && !loading.value.has(key)) void loadScope(key);
  }

  /** Loads the top level for the current database and opens the default scope. */
  async function loadTop(): Promise<void> {
    const id = connectionId.value;
    const caps = capabilities.value;
    if (id === null || !caps) return;
    reset();
    const started = generation;
    try {
      if (caps.schemas) {
        const [list, saved] = await Promise.all([
          core().schema.schemas({ connectionId: id, database: database.value }),
          core().uiState.get({ key: schemasKey(id, database.value) }),
        ]);
        if (started !== generation) return;
        schemas.value = list;
        const visible = (saved.value as { visible?: unknown } | null)?.visible;
        visibleSchemas.value =
          Array.isArray(visible) && visible.every((v) => typeof v === 'string') ? visible : null;
      } else if (caps.multipleDatabases) {
        await loadDatabases();
        if (started !== generation) return;
      }
    } catch (error) {
      if (started === generation) topError.value = message(error);
      return;
    }
    const preferred =
      scopes.value.find((s) => s.kind === 'root') ??
      scopes.value.find((s) =>
        caps.schemas ? s.schema === (info.value?.currentSchema ?? null) : s.database === database.value,
      );
    if (preferred) expandScope(preferred.key);
  }

  async function configureBrowse(name: string | null): Promise<void> {
    const id = connectionId.value;
    if (id === null) return;
    try {
      await core().sessions.configure({ connectionId: id, sessionKey: 'browse', database: name });
    } catch (error) {
      if (ctx) failure.value = { title: ctx.i18n.t('explorer.switcher.failed'), error: message(error) };
    }
  }

  /** Follows the active connection; called when it, or its connection info, changes. */
  async function follow(): Promise<void> {
    const id = workspace.activeConnectionId;
    const ready = id !== null && connections.infos[id] !== undefined;
    if (!ready) {
      connectionId.value = null;
      database.value = null;
      reset();
      return;
    }
    if (connectionId.value === id && capabilities.value) return;
    connectionId.value = id;
    const current = info.value?.currentDatabase ?? null;
    const stored = tabSet()?.database ?? null;
    database.value = stored ?? current;
    if (stored !== null && stored !== current) await configureBrowse(stored);
    await loadTop();
  }

  async function switchDatabase(name: string): Promise<void> {
    switcherOpen.value = false;
    const set = tabSet();
    if (set) {
      set.database = name;
      set.schema = null;
    }
    const caps = capabilities.value;
    database.value = name;
    await configureBrowse(name);
    if (caps?.schemas) await loadTop();
    else expandScope(scopeKey(name, null));
  }

  async function openSwitcher(): Promise<void> {
    if (!capabilities.value?.multipleDatabases) return;
    if (workspace.layout.sidebarWidth < 0 && ctx?.commands.exists('app.toggleSidebar'))
      await ctx.commands.execute('app.toggleSidebar');
    switcherOpen.value = true;
    try {
      await loadDatabases();
    } catch (error) {
      topError.value = message(error);
    }
  }

  async function setVisibleSchemas(names: readonly string[]): Promise<void> {
    const id = connectionId.value;
    if (id === null) return;
    const sorted = [...names].sort((a, b) => a.localeCompare(b));
    visibleSchemas.value = sorted;
    await core().uiState.set({ key: schemasKey(id, database.value), value: { visible: sorted } });
  }

  const visibleSchemaNames = computed(() =>
    schemas.value
      .filter((s) => (visibleSchemas.value ? visibleSchemas.value.includes(s.name) : !s.isSystem))
      .map((s) => s.name),
  );

  /** Binds the store to the shell; returns the function that unbinds it. */
  /**
   * Above this many objects in a loaded scope, the filter also asks schema.search (spec WP 2.1 item 3). It asks too
   * while any shown scope isn't loaded yet, and loads the scopes with hits, so the filter finds their objects (#72).
   */
  const SEARCH_THRESHOLD = 5000;
  const search = createLatestSearch(
    async (text, signal) => {
      const id = connectionId.value;
      const big = new Set(
        [...objects.value].filter(([, nodes]) => nodes.length > SEARCH_THRESHOLD).map(([k]) => k),
      );
      const unloaded = new Set(scopes.value.map((s) => s.key).filter((k) => !objects.value.has(k)));
      if (id === null || (big.size === 0 && unloaded.size === 0))
        return new Map<string, Map<string, number[]>>();
      const { items } = await core().schema.search({ connectionId: id, query: text, limit: 500 }, { signal });
      const hits = new Map<string, Map<string, number[]>>();
      const hitKeys: string[] = [];
      for (const item of items) {
        const key = scopeKey(item.ref.database, item.ref.schema);
        hitKeys.push(key);
        if (!big.has(key)) continue;
        const names = hits.get(key) ?? new Map<string, number[]>();
        names.set(item.ref.name, item.highlights);
        hits.set(key, names);
      }
      const toLoad = scopesToLoad(hitKeys, unloaded, loading.value);
      if (!signal.aborted) await Promise.all(toLoad.map((key) => loadScope(key)));
      return hits;
    },
    (hits) => (searchHits.value = hits ?? new Map()),
  );

  function setFilter(text: string): void {
    filter.value = text;
    search.set(text);
  }

  /** Re-reads the schema or database list without closing anything (invalidation). */
  async function reloadLists(): Promise<void> {
    const id = connectionId.value;
    const caps = capabilities.value;
    if (id === null || !caps) return;
    if (caps.schemas) {
      const list = await core().schema.schemas({ connectionId: id, database: database.value });
      if (connectionId.value === id) schemas.value = list;
    } else await loadDatabases();
  }

  /** Reloads only what a schema.invalidated event covers (acceptance criterion 6). */
  async function invalidated(event: Invalidation): Promise<void> {
    if (event.connectionId !== connectionId.value) return;
    const { top, keys } = affectedScopes(event, {
      database: database.value,
      schemas: capabilities.value?.schemas === true,
      loaded: [...objects.value.keys()],
    });
    try {
      if (top) await reloadLists();
    } catch (error) {
      topError.value = message(error);
    }
    await Promise.all(keys.map((key) => loadScope(key)));
  }

  /** Bumped by reveal, so the tree scrolls the selected row into view. */
  const revealed = ref(0);

  /** explorer.reveal: switches database if needed, opens the path to the object and selects it. */
  async function reveal(target: ObjectRef): Promise<void> {
    const caps = capabilities.value;
    if (!caps || target.connectionId !== connectionId.value) return;
    if (caps.schemas && target.database !== null && target.database !== database.value)
      await switchDatabase(target.database);
    if (caps.schemas && target.schema !== null && !visibleSchemaNames.value.includes(target.schema))
      await setVisibleSchemas([...visibleSchemaNames.value, target.schema]);
    const key = caps.schemas
      ? scopeKey(database.value, target.schema)
      : caps.multipleDatabases
        ? scopeKey(target.database, null)
        : scopeKey(database.value, null);
    const scope = scopes.value.find((s) => s.key === key);
    if (!scope) return;
    if (filter.value !== '') setFilter('');
    setOpen(key, true);
    if (!objects.value.has(key)) await loadScope(key);
    const node = (objects.value.get(key) ?? []).find(
      (n) =>
        n.ref.name === target.name &&
        n.ref.kind === target.kind &&
        (target.signature === undefined || n.ref.signature === target.signature),
    );
    if (!node) return;
    setOpen(groupId(scope, node.ref.kind === 'partition' ? 'table' : node.ref.kind), true);
    if (node.ref.kind === 'partition' && node.parentName !== undefined)
      setOpen(objectId(scope, { ...node.ref, name: node.parentName, kind: 'table' }), true);
    selected.value = objectId(scope, node.ref);
    revealed.value++;
  }

  function bind(context: FeatureContext): () => void {
    ctx = context;
    const unlisten = context.core.on('schema.invalidated', (event) => void invalidated(event));
    const loadEngineNames = (): void =>
      void context.core.drivers.list().then(
        (list) => (engineNames.value = new Map(list.map((d) => [d.engine, d.displayName]))),
        // Without the names the header shows the server's own version string.
        () => undefined,
      );
    loadEngineNames();
    // An installed, updated or removed driver (WP 5.2) changes the engines there are.
    const unlistenPlugins = context.core.on('plugins.changed', loadEngineNames);
    const stop = watch(
      () => [workspace.activeConnectionId, connections.infos] as const,
      () => void follow(),
      { immediate: true },
    );
    return () => {
      stop();
      unlisten();
      unlistenPlugins();
      search.dispose();
      ctx = null;
    };
  }

  const refOf = (scope: Scope): ObjectRef => ({
    connectionId: connectionId.value ?? '',
    database: scope.database,
    schema: scope.schema,
    name: scope.label,
    kind: scope.kind === 'schema' ? 'schema' : 'database',
  });

  return {
    connectionId,
    database,
    databases,
    schemas,
    visibleSchemas,
    visibleSchemaNames,
    objects,
    loading,
    errors,
    open,
    selected,
    marked,
    switcherOpen,
    topError,
    failure,
    filter,
    searchHits,
    setFilter,
    info,
    serverVersion,
    capabilities,
    config,
    scopes,
    bind,
    isOpen,
    setOpen,
    loadScope,
    expandScope,
    loadTop,
    switchDatabase,
    openSwitcher,
    setVisibleSchemas,
    refOf,
    reveal,
    revealed,
    context: (): FeatureContext | null => ctx,
  };
});
