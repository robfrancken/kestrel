import { ArrowLeftRight, ClipboardCopy, FileDown, GitCompareArrows, Play, SquareTerminal } from '@lucide/vue';

import { useConnectionsStore } from '#app/shell/stores/connections';
import { plain, useWorkspaceStore } from '#app/shell/stores/workspace';
import {
  defineFeature,
  type ContextKeys,
  type FeatureContext,
  type HandoffArgs,
  type MenuContext,
} from '#app/shell/types';
import { compareEnvironments, type CompareSchemasPayload } from './composables/handoff';
import { openQuietly } from './composables/scopes';
import type { DiffSession } from './composables/session';
import { useSchemaDiffStore } from './stores/diff';
import { DEFAULT_OPTIONS, SCHEMA_DIFF_TAB, type SchemaDiffPayload, type ScopeChoice } from './types';

// Schema diff (WP 5.12): compare two schemas of one engine family, see what differs, and script or apply the
// selected differences on the target. The tab lives in the target connection's tab set, so the title bar's
// environment cues, the safety rung and the confirmation all name what changes. Other features and Projects reach it
// through `schemaDiff.open` and the hand-off `database.compareSchemas`.

let feature: FeatureContext | null = null;

const onTab = (c: ContextKeys) => c['tab.type'] === SCHEMA_DIFF_TAB;
const connected = (c: ContextKeys) => c['connection.id'] !== null;

/** The active Schema diff tab's session. */
function activeSession(): DiffSession | null {
  const tab = feature?.tabs.active();
  return tab?.type === SCHEMA_DIFF_TAB ? useSchemaDiffStore().get(tab.id) : null;
}

/** A schema or database node of the explorer, as a scope. */
function nodeScope(ctx: MenuContext): ScopeChoice | undefined {
  const ref = ctx.target?.ref;
  if (ref?.kind === 'schema')
    return { connectionId: ref.connectionId, database: ref.database, schema: ref.name };
  if (ref?.kind === 'database') return { connectionId: ref.connectionId, database: ref.name, schema: null };
  return undefined;
}

/** Makes the target's tab set the active one, opening the connection when it isn't open. */
async function showTarget(ctx: FeatureContext, connectionId: string): Promise<boolean> {
  const workspace = useWorkspaceStore();
  if (workspace.activeConnectionId === connectionId) return true;
  if (!useConnectionsStore().infos[connectionId]) {
    if (ctx.commands.exists('connections.open'))
      return (await ctx.commands.execute('connections.open', { connectionId })) !== false;
    await openQuietly(ctx.core, connectionId);
  }
  workspace.setActiveConnection(connectionId);
  return true;
}

/**
 * Opens (or focuses) the Schema diff tab of the target, which defaults to the active connection's current scope; the
 * source defaults to the target. Given scopes replace the open tab's.
 */
async function openDiff(
  ctx: FeatureContext,
  args: { source?: ScopeChoice; target?: ScopeChoice } | undefined,
): Promise<string | null> {
  const targetId =
    args?.target?.connectionId ?? args?.source?.connectionId ?? useWorkspaceStore().activeConnectionId;
  if (targetId === null || !(await showTarget(ctx, targetId))) return null;
  const info = useConnectionsStore().infos[targetId];
  const target = args?.target ?? {
    connectionId: targetId,
    database: info?.currentDatabase ?? null,
    schema: info?.currentSchema ?? null,
  };
  const existing = ctx.tabs.find((tab) => tab.type === SCHEMA_DIFF_TAB && tab.connectionId === targetId);
  const previous = existing?.payload as SchemaDiffPayload | undefined;
  const payload: SchemaDiffPayload = {
    source: args?.source ?? previous?.source ?? target,
    target: args?.target ?? previous?.target ?? target,
    options: previous?.options ?? DEFAULT_OPTIONS,
  };
  if (existing) {
    // New scopes make the open tab's result stale.
    if (args?.source || args?.target) useSchemaDiffStore().get(existing.id)?.update(plain(payload));
    return ctx.tabs.open(
      { ...existing, payload: plain(payload) },
      { replaceId: existing.id, activate: true },
    );
  }
  return ctx.tabs.open(
    {
      type: SCHEMA_DIFF_TAB,
      title: ctx.i18n.t('schemaDiff.tab.title'),
      connectionId: targetId,
      pinned: false,
      payload: plain(payload),
    },
    { activate: true },
  );
}

/** A command on the active tab's session. */
const onSession = (id: string, title: string, icon: typeof Play, action: (s: DiffSession) => unknown) => ({
  id,
  title,
  category: 'schemaDiff.category',
  icon,
  when: onTab,
  run: () => {
    const session = activeSession();
    return session ? action(session) : undefined;
  },
});

export default defineFeature({
  id: 'schema-diff',
  tabTypes: [
    {
      type: SCHEMA_DIFF_TAB,
      component: () => import('./components/SchemaDiffTab.vue'),
      icon: GitCompareArrows,
      // The app's own words, so in the interface language (WP 5.22).
      title: (tab) => feature?.i18n.t('schemaDiff.tab.title') ?? tab.title,
      onClose: (tab) => useSchemaDiffStore().dispose(tab.id),
    },
  ],
  commands: [
    {
      id: 'schemaDiff.open',
      title: 'schemaDiff.command.open',
      category: 'schemaDiff.category',
      icon: GitCompareArrows,
      when: connected,
      run: (args) =>
        openDiff(feature as FeatureContext, args as { source?: ScopeChoice; target?: ScopeChoice }),
    },
    {
      ...onSession('schemaDiff.compare', 'schemaDiff.command.compare', GitCompareArrows, (s) => s.compare()),
      keybinding: { key: 'Mod+Enter' },
    },
    onSession('schemaDiff.swap', 'schemaDiff.command.swap', ArrowLeftRight, (s) => s.swap()),
    onSession('schemaDiff.apply', 'schemaDiff.command.apply', Play, (s) => s.review()),
    onSession('schemaDiff.copyScript', 'schemaDiff.command.copyScript', ClipboardCopy, (s) => s.copy()),
    onSession('schemaDiff.saveScript', 'schemaDiff.command.saveScript', FileDown, (s) => s.save()),
    onSession('schemaDiff.openScriptInQuery', 'schemaDiff.command.openScriptInQuery', SquareTerminal, (s) =>
      s.openInQuery(),
    ),
    {
      // Workflow 8 (suite principles §5.3): a Project or another applet asks to compare two environments' schemas.
      id: 'database.compareSchemas',
      title: 'schemaDiff.command.compareEnvironments',
      category: 'schemaDiff.category',
      icon: GitCompareArrows,
      palette: false,
      handoff: {
        kinds: [],
        describe: (payload, t) => {
          const [source, target] = (payload as CompareSchemasPayload).environments;
          return t('schemaDiff.handoff.describe', { source, target });
        },
      },
      run: (args) =>
        compareEnvironments(feature as FeatureContext, args as HandoffArgs<CompareSchemasPayload>),
    },
  ],
  menus: [
    {
      menu: 'objectContext',
      command: 'schemaDiff.open',
      title: 'schemaDiff.menu.compareWith',
      args: (ctx) => ({ source: nodeScope(ctx) }),
      when: (ctx) => nodeScope(ctx) !== undefined,
      group: '4-compare',
      order: 1,
    },
    {
      menu: 'connectionContext',
      command: 'schemaDiff.open',
      title: 'schemaDiff.menu.compareSchemas',
      args: (ctx) =>
        ctx.target?.connectionId
          ? { target: { connectionId: ctx.target.connectionId, database: null, schema: null } }
          : undefined,
      when: (ctx) => ctx.target?.connectionId !== undefined,
      group: '4-compare',
      order: 1,
    },
  ],
  setup(ctx) {
    feature = ctx;
    return () => {
      feature = null;
    };
  },
});
