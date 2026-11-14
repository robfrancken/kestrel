import type {
  DbPrincipal,
  DbPrincipalList,
  ObjectRef,
  PrincipalRef,
  PrivilegeGrant,
  SecurityCapabilities,
  SuiteError,
} from '@suite/contracts';
import { toSuiteError } from '@suite/contracts';
import { computed, shallowRef, type ComputedRef, type ShallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { principalKey, type StagedChange } from './changes';
import { grantsIn } from './matrix';
import { createSecretBox, type SecretBox } from './secrets';

// One Users & roles tab's state (WP 5.11 plan §2.9). It outlives the tab's component, which mounts only while the tab
// is on screen. The accounts come from users.list; the privileges matrix reads the chosen database's grants (every
// account's, so the matrix can pivot them and show what an account holds through a role) and that schema's objects.
// Staged changes and their passwords live here, in memory only: the payload the shell saves holds none of them, and
// the passwords stay in the secret box, never in a ref.

export type DetailView = 'attributes' | 'membership' | 'settings' | 'privileges';
export type AccountFilter = 'all' | 'users' | 'roles';
export type MatrixMode = 'byAccount' | 'byObject';
export type UsersDialog = 'review' | 'newUser' | 'newRole' | 'template' | 'password' | 'drop' | null;

export interface UsersPayload {
  view: DetailView;
  filter: AccountFilter;
  showBuiltIn: boolean;
  selected: PrincipalRef | null;
  database: string | null;
  schema: string | null;
  mode: MatrixMode;
  /** The object the matrix shows by account, when `mode` is byObject. */
  object: ObjectRef | null;
}

export const DEFAULT_PAYLOAD: UsersPayload = {
  view: 'attributes',
  filter: 'all',
  showBuiltIn: false,
  selected: null,
  database: null,
  schema: null,
  mode: 'byAccount',
  object: null,
};

/** The object kinds the matrix grants on. */
const MATRIX_KINDS: ObjectRef['kind'][] = [
  'table',
  'partition',
  'view',
  'materializedView',
  'foreignTable',
  'sequence',
];

export interface UsersTab {
  readonly tabId: string;
  readonly connectionId: string;
  readonly payload: ShallowRef<UsersPayload>;
  readonly principals: ShallowRef<DbPrincipalList | null>;
  readonly error: ShallowRef<SuiteError | null>;
  readonly loading: ShallowRef<boolean>;
  readonly search: ShallowRef<string>;
  /** The accounts the list shows: the filter, built-in roles and the search applied. */
  readonly visible: ComputedRef<DbPrincipal[]>;
  readonly selected: ComputedRef<DbPrincipal | null>;
  readonly changes: ShallowRef<StagedChange[]>;
  readonly box: SecretBox;
  readonly grants: ShallowRef<PrivilegeGrant[] | null>;
  readonly objects: ShallowRef<ObjectRef[]>;
  readonly databases: ShallowRef<string[]>;
  readonly schemas: ShallowRef<string[]>;
  readonly scopeError: ShallowRef<SuiteError | null>;
  /** The dialog the tab shows; commands from the palette open one through it. */
  readonly dialog: ShallowRef<UsersDialog>;
  security(): SecurityCapabilities | undefined;
  refresh(): Promise<void>;
  loadScope(): Promise<void>;
  /** Updates the payload and reads the grants and objects again: another database, schema or object. */
  setScope(patch: Partial<UsersPayload>): Promise<void>;
  update(patch: Partial<UsersPayload>): void;
  select(ref: PrincipalRef | null): void;
  /** Replaces the staged changes (a stage, an unstage). */
  setChanges(next: StagedChange[]): void;
  /** Drops every staged change and every password. */
  discard(): void;
  dispose(): void;
}

export interface UsersTabDeps {
  ctx: Pick<FeatureContext, 'core' | 'context' | 'tabs'>;
  tabId: string;
  connectionId: string;
  payload: Partial<UsersPayload>;
}

const refOf = (principal: DbPrincipal): PrincipalRef =>
  principal.host === null ? { name: principal.name } : { name: principal.name, host: principal.host };

export function createUsersTab(deps: UsersTabDeps): UsersTab {
  const { ctx, tabId, connectionId } = deps;
  const payload = shallowRef<UsersPayload>({ ...DEFAULT_PAYLOAD, ...deps.payload });
  const principals = shallowRef<DbPrincipalList | null>(null);
  const error = shallowRef<SuiteError | null>(null);
  const loading = shallowRef(false);
  const search = shallowRef('');
  const changes = shallowRef<StagedChange[]>([]);
  const box = createSecretBox();
  const grants = shallowRef<PrivilegeGrant[] | null>(null);
  const objects = shallowRef<ObjectRef[]>([]);
  const databases = shallowRef<string[]>([]);
  const schemas = shallowRef<string[]>([]);
  const scopeError = shallowRef<SuiteError | null>(null);
  const dialog = shallowRef<UsersDialog>(null);
  let disposed = false;

  const visible = computed(() => {
    const { filter, showBuiltIn } = payload.value;
    const text = search.value.trim().toLowerCase();
    return (principals.value?.items ?? []).filter(
      (principal) =>
        (filter === 'all' || (filter === 'users') === (principal.kind === 'user')) &&
        (showBuiltIn || principal.attributes['builtIn'] !== true) &&
        (text === '' || `${principal.name}@${principal.host ?? ''}`.toLowerCase().includes(text)),
    );
  });

  const selected = computed(() => {
    const ref = payload.value.selected;
    if (ref === null) return null;
    const key = principalKey(ref);
    return principals.value?.items.find((principal) => principalKey(refOf(principal)) === key) ?? null;
  });

  function update(patch: Partial<UsersPayload>): void {
    const next = { ...payload.value, ...patch };
    payload.value = next;
    ctx.tabs.update(tabId, { payload: next });
  }

  async function loadScope(): Promise<void> {
    try {
      scopeError.value = null;
      const listed = await ctx.core.schema.databases({ connectionId });
      databases.value = listed;
      let database = payload.value.database;
      if (database === null || !listed.includes(database)) {
        const config = await ctx.core.connections.get({ id: connectionId });
        database =
          config.database !== null && listed.includes(config.database)
            ? config.database
            : (listed[0] ?? null);
      }
      let schema: string | null = null;
      if (ctx.context.get('connection.capabilities')?.schemas === true && database !== null) {
        const found = (await ctx.core.schema.schemas({ connectionId, database })).filter((s) => !s.isSystem);
        schemas.value = found.map((s) => s.name);
        const wanted = payload.value.schema;
        schema =
          wanted !== null && schemas.value.includes(wanted)
            ? wanted
            : schemas.value.includes('public')
              ? 'public'
              : (schemas.value[0] ?? null);
      } else schemas.value = [];
      if (database !== payload.value.database || schema !== payload.value.schema)
        update({ database, schema });
      if (database === null) {
        grants.value = [];
        objects.value = [];
        return;
      }
      // Every account's grants in the database, so the matrix can show what one holds through a role.
      const [listedGrants, nodes] = await Promise.all([
        ctx.core.users.privileges({
          connectionId,
          object: { connectionId, database: null, schema: null, name: database, kind: 'database' },
        }),
        ctx.core.schema.objects({ connectionId, database, schema, kinds: MATRIX_KINDS }),
      ]);
      if (disposed) return;
      grants.value = grantsIn(listedGrants.items, database);
      objects.value = nodes.map((node) => node.ref);
    } catch (cause) {
      scopeError.value = toSuiteError(cause);
    }
  }

  async function refresh(): Promise<void> {
    loading.value = true;
    try {
      error.value = null;
      const listed = await ctx.core.users.list({ connectionId });
      if (disposed) return;
      principals.value = listed;
      if (payload.value.selected === null && listed.items[0]) update({ selected: refOf(listed.items[0]) });
      if (ctx.context.get('connection.capabilities')?.features?.includes('privileges')) await loadScope();
    } catch (cause) {
      error.value = toSuiteError(cause);
    } finally {
      loading.value = false;
    }
  }

  return {
    tabId,
    connectionId,
    payload,
    principals,
    error,
    loading,
    search,
    visible,
    selected,
    changes,
    box,
    grants,
    objects,
    databases,
    schemas,
    scopeError,
    dialog,
    security: () => ctx.context.get('connection.capabilities')?.security,
    refresh,
    loadScope,
    async setScope(patch) {
      update(patch);
      await loadScope();
    },
    update,
    select: (ref) => update({ selected: ref }),
    setChanges(next) {
      changes.value = next;
    },
    discard() {
      changes.value = [];
      box.clear();
    },
    dispose() {
      disposed = true;
      changes.value = [];
      box.clear();
    },
  };
}

export { refOf };
