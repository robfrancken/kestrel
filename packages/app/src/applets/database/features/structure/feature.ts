import type { ObjectKind, ObjectRef } from '@suite/contracts';
import { Grid2x2Plus, TableProperties } from '@lucide/vue';

import { useConnectionsStore } from '#app/shell/stores/connections';
import {
  defineFeature,
  type ContextKeys,
  type FeatureContext,
  type MenuContext,
  type TabOf,
} from '#app/shell/types';
import { editableDefinition, rewriteDefinition } from './composables/definition';
import { closeDialog, openDialog } from './composables/dialog-host';
import { serverEngine } from './composables/engine-options';
import { structureLimits } from './composables/limits';
import { connectionLabel, qualifiedName, type ConnectionLabel } from './composables/labels';
import { pickExact } from './composables/pick';
import { useStagedStore } from './stores/staged';
import { hasStructure, plain, sameObject, type StructurePayload } from './types';

// The structure editor (WP 2.4): view and change table structure through forms, previewed as exact SQL first;
// create tables; drop, truncate and rename objects, schemas and databases; edit view and routine definitions in a
// query tab. Other features reach it through these command ids (spec 03 §7.1).

let feature: FeatureContext | null = null;

const RENAMEABLE: ReadonlySet<ObjectKind> = new Set([
  'table',
  'view',
  'materializedView',
  'partition',
  'foreignTable',
  'sequence',
]);
const TRUNCATABLE: ReadonlySet<ObjectKind> = new Set(['table', 'partition']);

/** Rename, Truncate and Drop can't run on a read-only connection: the menu says so up front (hunt 8 D6). */
const readOnlyReason = (ctx: MenuContext): string | null =>
  ctx['safety.level'] === 'readOnly' ? 'structure.menu.readOnly' : null;

/** Where a command without arguments acts: the active connection's current database and schema. */
function activeLocation(): { connectionId: string; database: string | null; schema: string | null } | null {
  const info = useConnectionsStore().activeInfo;
  if (!info) return null;
  return { connectionId: info.connectionId, database: info.currentDatabase, schema: info.currentSchema };
}

function activeConnection(ctx: FeatureContext, connectionId: string): ConnectionLabel {
  const config = useConnectionsStore().byId(connectionId);
  return connectionLabel(
    (key, params) => ctx.i18n.t(key, params),
    config?.name ?? connectionId,
    config?.environment ?? 'local',
  );
}

/**
 * The object a command acts on: its `ref` argument; else the active structure tab's object (palette); else one the
 * user names, found with schema.search. A named object must match exactly (ignoring case), so a typo never targets
 * another object; the near matches are named in the error instead. A name that still matches several objects after
 * pickExact's preferences is never picked: the error lists them by schema. `action` names the prompt ("Drop which
 * object?").
 */
async function resolveRef(
  ctx: FeatureContext,
  args: { ref?: ObjectRef } | undefined,
  accept: (kind: ObjectKind) => boolean,
  action: 'open' | 'drop' | 'truncate' | 'rename' | 'editDefinition',
): Promise<ObjectRef | null> {
  if (args?.ref) return plain(args.ref);
  const tab = ctx.tabs.active();
  const payload = tab?.type === 'structure' ? (tab.payload as StructurePayload) : null;
  if (payload?.mode === 'edit' && accept(payload.ref.kind)) return plain(payload.ref);
  const here = activeLocation();
  if (!here) return null;
  const name = await ctx.dialogs.prompt({
    title: ctx.i18n.t(`structure.pick.title.${action}`),
    label: ctx.i18n.t('structure.pick.label'),
    confirmLabel: ctx.i18n.t('structure.pick.confirm'),
  });
  if (!name?.trim()) return null;
  const { items } = await ctx.core.schema.search({
    connectionId: here.connectionId,
    query: name.trim(),
    limit: 20,
  });
  const candidates = items.filter((item) => accept(item.ref.kind));
  const picked = pickExact(
    candidates.map((item) => item.ref),
    name.trim(),
    here,
  );
  if ('ref' in picked) return plain(picked.ref);
  if (picked.ambiguous.length > 0) {
    ctx.toasts.show({
      kind: 'error',
      title: ctx.i18n.t('structure.pick.ambiguous', {
        name: name.trim(),
        matches: picked.ambiguous.map(qualifiedName).join(', '),
      }),
    });
    return null;
  }
  const near = [...new Set(candidates.slice(0, 3).map((item) => item.ref.name))].join(', ');
  ctx.toasts.show({
    kind: 'error',
    title: ctx.i18n.t(near ? 'structure.pick.notFoundNear' : 'structure.pick.notFound', {
      name: name.trim(),
      near,
    }),
  });
  return null;
}

function openStructure(ctx: FeatureContext, ref: ObjectRef): string {
  const existing = ctx.tabs.find(
    (tab) =>
      tab.type === 'structure' &&
      (tab.payload as StructurePayload).mode === 'edit' &&
      sameObject((tab.payload as { ref: ObjectRef }).ref, ref),
  );
  if (existing) return ctx.tabs.open(existing, { replaceId: existing.id, activate: true });
  const payload: StructurePayload = { mode: 'edit', ref };
  return ctx.tabs.open(
    { type: 'structure', title: ref.name, connectionId: ref.connectionId, pinned: false, payload },
    { activate: true },
  );
}

function openCreateTable(
  ctx: FeatureContext,
  args: { database?: string | null; schema?: string | null },
): string | undefined {
  const here = activeLocation();
  if (!here) return undefined;
  const payload: StructurePayload = {
    mode: 'create',
    connectionId: here.connectionId,
    database: args.database === undefined ? here.database : args.database,
    schema: args.schema === undefined ? here.schema : args.schema,
  };
  return ctx.tabs.open(
    {
      type: 'structure',
      title: ctx.i18n.t('structure.tab.newTable'),
      connectionId: here.connectionId,
      pinned: false,
      payload,
    },
    { activate: true },
  );
}

async function showDialog(
  ctx: FeatureContext,
  load: () => Promise<{ default: object }>,
  props: Record<string, unknown>,
): Promise<void> {
  const { default: component } = await load();
  openDialog(ctx, component, props);
}

async function editDefinition(ctx: FeatureContext, args: { ref?: ObjectRef } | undefined): Promise<void> {
  const ref = await resolveRef(ctx, args, editableDefinition, 'editDefinition');
  if (!ref) return;
  const { sql } = await ctx.core.schema.ddl({ ref });
  const engine = ctx.context.get('connection.engine');
  await ctx.commands.execute('query.newTab', {
    sql: engine ? rewriteDefinition(sql, ref, engine) : sql,
    connectionId: ref.connectionId,
  });
}

/** How to ask before a tab's staged changes are lost, or null when it has none. */
function askToClose(tab: TabOf<StructurePayload>): (() => Promise<boolean>) | null {
  const ctx = feature;
  if (!ctx || !useStagedStore().dirty(tab.id)) return null;
  return () =>
    ctx.dialogs.confirm({
      title: ctx.i18n.t('structure.close.title', { name: tab.title }),
      message: ctx.i18n.t('structure.close.message'),
      confirmLabel: ctx.i18n.t('structure.close.confirm'),
      destructive: true,
    });
}

const connected = (ctx: ContextKeys): boolean => ctx['connection.id'] !== null;
/** Whether a query tab can be opened (WP 2.3). Asks the registry: a menu's context may be a plain copy. */
const canOpenQuery = (): boolean => feature?.commands.exists('query.newTab') ?? false;
const targetRef = (ctx: MenuContext): ObjectRef | undefined => ctx.target?.ref;
const targetKind = (ctx: MenuContext): ObjectKind | undefined => targetRef(ctx)?.kind;
const refArgs = (ctx: MenuContext): { ref: ObjectRef | undefined } => ({ ref: targetRef(ctx) });

export default defineFeature({
  id: 'structure',
  tabTypes: [
    {
      type: 'structure',
      component: () => import('./components/StructureTab.vue'),
      icon: TableProperties,
      title: (tab: TabOf<StructurePayload>) =>
        tab.payload.mode === 'edit' ? tab.payload.ref.name : tab.title,
      titleIsName: (tab: TabOf<StructurePayload>) => tab.payload.mode === 'edit',
      // Staged changes are lost on close: ask first.
      canClose: (tab: TabOf<StructurePayload>) => askToClose(tab)?.() ?? true,
      // Hunt 5 F11, F12: they live only in memory, so closing the window or quitting asks the same.
      closing: (tab: TabOf<StructurePayload>) => askToClose(tab),
      onClose: (tab: TabOf<StructurePayload>) => useStagedStore().dispose(tab.id),
    },
  ],
  commands: [
    {
      id: 'structure.open',
      title: 'structure.command.open',
      category: 'structure.category',
      icon: TableProperties,
      when: connected,
      run: async (args: { ref?: ObjectRef } | undefined) => {
        if (!feature) return undefined;
        const ref = await resolveRef(
          feature,
          args,
          (kind) => hasStructure({ connectionId: '', database: null, schema: null, name: '', kind }),
          'open',
        );
        return ref ? openStructure(feature, ref) : undefined;
      },
    },
    {
      id: 'structure.createTable',
      title: 'structure.command.createTable',
      category: 'structure.category',
      icon: Grid2x2Plus,
      when: (ctx) =>
        connected(ctx) && structureLimits(ctx['connection.capabilities']).operation('createTable'),
      run: (args: { database?: string | null; schema?: string | null } | undefined) =>
        feature ? openCreateTable(feature, args ?? {}) : undefined,
    },
    {
      id: 'structure.drop',
      title: 'structure.command.drop',
      category: 'structure.category',
      when: (ctx) =>
        connected(ctx) && structureLimits(ctx['connection.capabilities']).operation('dropObject'),
      run: async (args: { ref?: ObjectRef } | undefined) => {
        const ctx = feature;
        if (!ctx) return;
        const ref = await resolveRef(ctx, args, () => true, 'drop');
        if (!ref) return;
        await showDialog(ctx, () => import('./components/ops/DropDialog.vue'), {
          target: ref,
          connection: activeConnection(ctx, ref.connectionId),
          engine: serverEngine(ref.connectionId),
        });
      },
    },
    {
      id: 'structure.truncate',
      title: 'structure.command.truncate',
      category: 'structure.category',
      when: (ctx) =>
        connected(ctx) && structureLimits(ctx['connection.capabilities']).operation('truncateTable'),
      run: async (args: { ref?: ObjectRef } | undefined) => {
        const ctx = feature;
        if (!ctx) return;
        const ref = await resolveRef(ctx, args, (kind) => TRUNCATABLE.has(kind), 'truncate');
        if (!ref) return;
        await showDialog(ctx, () => import('./components/ops/TruncateDialog.vue'), {
          target: ref,
          connection: activeConnection(ctx, ref.connectionId),
          engine: serverEngine(ref.connectionId),
        });
      },
    },
    {
      id: 'structure.rename',
      title: 'structure.command.rename',
      category: 'structure.category',
      when: (ctx) =>
        connected(ctx) && structureLimits(ctx['connection.capabilities']).operation('renameObject'),
      run: async (args: { ref?: ObjectRef } | undefined) => {
        const ctx = feature;
        if (!ctx) return;
        const ref = await resolveRef(ctx, args, (kind) => RENAMEABLE.has(kind), 'rename');
        if (!ref) return;
        await showDialog(ctx, () => import('./components/ops/RenameDialog.vue'), {
          target: ref,
          connection: activeConnection(ctx, ref.connectionId),
        });
      },
    },
    {
      id: 'structure.createSchema',
      title: 'structure.command.createSchema',
      category: 'structure.category',
      when: (ctx) =>
        connected(ctx) &&
        ctx['connection.capabilities']?.schemas === true &&
        structureLimits(ctx['connection.capabilities']).operation('createSchema'),
      run: async (args: { database?: string | null } | undefined) => {
        const ctx = feature;
        const here = activeLocation();
        if (!ctx || !here) return;
        await showDialog(ctx, () => import('./components/ops/CreateSchemaDialog.vue'), {
          connectionId: here.connectionId,
          database: args?.database === undefined ? here.database : args.database,
          connection: activeConnection(ctx, here.connectionId),
        });
      },
    },
    {
      id: 'structure.createDatabase',
      title: 'structure.command.createDatabase',
      category: 'structure.category',
      when: (ctx) =>
        connected(ctx) &&
        ctx['connection.capabilities']?.multipleDatabases === true &&
        structureLimits(ctx['connection.capabilities']).operation('createDatabase'),
      run: async () => {
        const ctx = feature;
        const here = activeLocation();
        if (!ctx || !here) return;
        await showDialog(ctx, () => import('./components/ops/CreateDatabaseDialog.vue'), {
          connectionId: here.connectionId,
          connection: activeConnection(ctx, here.connectionId),
          engine: ctx.context.get('connection.engine'),
        });
      },
    },
    {
      id: 'structure.editDefinition',
      title: 'structure.command.editDefinition',
      category: 'structure.category',
      // Opens a query tab, so it exists only once the query feature does.
      when: (ctx) => connected(ctx) && canOpenQuery(),
      run: (args: { ref?: ObjectRef } | undefined) => (feature ? editDefinition(feature, args) : undefined),
    },
  ],
  menus: [
    {
      menu: 'objectContext',
      command: 'structure.open',
      group: '1-structure',
      order: 1,
      args: refArgs,
      when: (ctx) => {
        const ref = targetRef(ctx);
        return ref !== undefined && hasStructure(ref);
      },
    },
    {
      menu: 'objectContext',
      command: 'structure.editDefinition',
      group: '1-structure',
      order: 2,
      args: refArgs,
      when: (ctx) => canOpenQuery() && editableDefinition(targetKind(ctx) ?? 'database'),
    },
    {
      menu: 'objectContext',
      command: 'structure.createTable',
      group: '1-structure',
      order: 3,
      args: (ctx) => {
        const ref = targetRef(ctx);
        return ref?.kind === 'schema'
          ? { database: ref.database, schema: ref.name }
          : { database: ref?.name ?? null, schema: null };
      },
      when: (ctx) => targetKind(ctx) === 'schema' || targetKind(ctx) === 'database',
    },
    {
      menu: 'objectContext',
      command: 'structure.createSchema',
      group: '1-structure',
      order: 4,
      args: (ctx) => ({ database: targetRef(ctx)?.name ?? null }),
      when: (ctx) => targetKind(ctx) === 'database' && ctx['connection.capabilities']?.schemas === true,
    },
    {
      menu: 'objectContext',
      command: 'structure.createDatabase',
      group: '1-structure',
      order: 5,
      when: (ctx) =>
        targetKind(ctx) === 'database' && ctx['connection.capabilities']?.multipleDatabases === true,
    },
    { menu: 'app.connection', command: 'structure.createDatabase', group: '5-structure', order: 1 },
    { menu: 'app.connection', command: 'structure.createSchema', group: '5-structure', order: 2 },
    {
      menu: 'objectContext',
      command: 'structure.rename',
      title: 'structure.menu.rename',
      group: '7-change',
      disabledReason: readOnlyReason,
      order: 1,
      args: refArgs,
      when: (ctx) => RENAMEABLE.has(targetKind(ctx) ?? 'database'),
    },
    {
      menu: 'objectContext',
      command: 'structure.truncate',
      title: 'structure.menu.truncate',
      group: '7-change',
      disabledReason: readOnlyReason,
      order: 2,
      args: refArgs,
      when: (ctx) => TRUNCATABLE.has(targetKind(ctx) ?? 'database'),
    },
    {
      menu: 'objectContext',
      command: 'structure.drop',
      title: 'structure.menu.drop',
      group: '7-change',
      disabledReason: readOnlyReason,
      order: 3,
      args: refArgs,
      when: (ctx) => targetRef(ctx) !== undefined,
    },
    {
      menu: 'tableToolbar',
      command: 'structure.open',
      title: 'structure.command.toolbar',
      args: refArgs,
      when: (ctx) => {
        const ref = targetRef(ctx);
        return ref !== undefined && hasStructure(ref);
      },
    },
  ],
  setup(ctx) {
    feature = ctx;
    return () => {
      closeDialog();
      feature = null;
    };
  },
});
