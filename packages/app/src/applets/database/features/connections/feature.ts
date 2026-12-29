import { suiteError } from '@suite/contracts';
import {
  Copy,
  Download,
  FileCode,
  FolderInput,
  FolderPlus,
  KeyRound,
  Link,
  Plug,
  Plus,
  Trash2,
  Unplug,
  Upload,
} from '@lucide/vue';

import { gate } from '#app/shell/gate';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { defineFeature, type FeatureContext, type HandoffArgs, type MenuContext } from '#app/shell/types';
import { connectionActions } from './composables/actions';
import { fillFromEnv } from './composables/env-fill';
import { closeConnection } from './composables/close';
import { registerHomeTool } from './composables/home';
import { registerSearch } from './composables/search';
import { openConnection } from './composables/open';
import { listenForPrompts } from './composables/prompts';
import { quickConnect } from './composables/quick-connect';
import { useConnectionsUiStore } from './stores/ui';

// The connections feature (WP 1.11): the Database welcome view, the connection form, opening connections, the
// prompt dialogs the core relies on, the known-hosts manager and quick connect. See README.md.

let shared: FeatureContext | null = null;
/** The feature context `setup` received; commands run outside components. */
function feature(): FeatureContext {
  if (!shared) throw suiteError('INTERNAL', 'The connections feature is not set up');
  return shared;
}

const targetConnection = (ctx: MenuContext): { connectionId: string | undefined } => ({
  connectionId: ctx.target?.connectionId,
});
const hasTarget = (ctx: MenuContext): boolean => ctx.target?.connectionId !== undefined;
/** The row is the connection this window shows. */
const targetIsOpenHere = (ctx: MenuContext): boolean =>
  hasTarget(ctx) && ctx.target?.connectionId === ctx['connection.id'];

function connectionIdOf(args: { connectionId?: string } | undefined, active: string | null): string {
  const id = args?.connectionId ?? active;
  if (!id) throw suiteError('INVALID_INPUT', 'No connection was given');
  return id;
}

/**
 * The hand-off from a Project environment (suite integration §5.5, widened by suite principles §5.1): opens the target;
 * without one, the environment's linked connection. It never picks one of several, nor guesses at none: the Project
 * overview shows the environment's links to choose or make one. Without a Project, the connections list. `database`
 * opens it on that database (database.openConnection, local sites design §9.4).
 */
async function openEnvironmentConnection(
  ctx: FeatureContext,
  args: HandoffArgs,
  database?: string,
): Promise<unknown> {
  const { projectId, environmentKey, targetId } = args;
  const open = (connectionId: string) =>
    openConnection(ctx, connectionId, {
      newWindow: false,
      background: false,
      ...(database === undefined ? {} : { database }),
    });
  if (targetId !== undefined) return open(targetId);
  if (projectId !== undefined && environmentKey !== undefined) {
    const { links } = await ctx.core.projects.resolve({ projectId, environmentKey });
    const linked = links.filter((l) => l.applet === 'database' && l.kind === 'connection');
    const [only] = linked;
    if (linked.length === 1 && only !== undefined) return open(only.targetId);
    return ctx.commands.execute('projects.showOverview', { projectId, environmentKey });
  }
  if (ctx.commands.exists('openAnything.show'))
    return ctx.commands.execute('openAnything.show', { query: '' });
  return undefined;
}

/** database.openConnection's payload, checked against the catalogue before the command runs. */
interface OpenConnectionPayload {
  database?: string;
}

const hasConnection = (c: { 'connection.id': string | null }): boolean => c['connection.id'] !== null;
const connectionArg = (args: unknown, context: { 'connection.id': string | null }): string =>
  connectionIdOf(args as { connectionId?: string } | undefined, context['connection.id']);

/** Moves a connection into `groupId`, or the group whose name the user types. */
async function moveToGroup(
  ctx: FeatureContext,
  connectionId: string,
  groupId: string | undefined,
): Promise<void> {
  const store = useConnectionsStore();
  let target = groupId;
  if (target === undefined) {
    const current = store.groups.find((g) => g.id === store.byId(connectionId)?.groupId);
    const name = (
      await ctx.dialogs.prompt({
        title: ctx.i18n.t('connections.group.moveTitle'),
        label: ctx.i18n.t('connections.group.moveLabel', {
          names: store.groups.map((g) => g.name).join(', '),
        }),
        confirmLabel: ctx.i18n.t('connections.group.moveConfirm'),
        ...(current ? { initial: current.name } : {}),
      })
    )?.trim();
    if (!name) return;
    target = store.groups.find((g) => g.name.toLowerCase() === name.toLowerCase())?.id;
    if (target === undefined) {
      ctx.toasts.show({ kind: 'error', title: ctx.i18n.t('connections.group.notFound', { name }) });
      return;
    }
  }
  await connectionActions(ctx).moveConnection(connectionId, { kind: 'group', id: target }, 'inside');
}

export default defineFeature({
  id: 'connections',
  welcomeView: () => import('./components/WelcomeView.vue'),
  // Shows nothing itself: it hosts the feature's dialogs while a connection is open (see ConnectionsOverlay.vue).
  statusBarItems: [
    {
      id: 'connections.overlay',
      align: 'right',
      order: 1000,
      component: () => import('./components/ConnectionsOverlay.vue'),
    },
  ],
  commands: [
    {
      id: 'connections.new',
      title: 'connections.command.new',
      category: 'connections.category',
      icon: Plus,
      keybinding: { key: 'Mod+N' },
      run: (args) => {
        useConnectionsUiStore().openForm({
          connectionId: null,
          groupId: (args as { groupId?: string } | undefined)?.groupId ?? null,
        });
      },
    },
    {
      // Server observability (contract 2.64.0): the monitor applet's "Add a connection" where no connection is linked to
      // the environment. It opens the empty form, and nothing else.
      id: 'database.newConnection',
      title: 'connections.command.new',
      category: 'connections.category',
      icon: Plus,
      palette: false,
      handoff: { kinds: [], describe: (_payload, t) => t('connections.handoff.new') },
      run: () => {
        useConnectionsUiStore().openForm({ connectionId: null, groupId: null });
      },
    },
    {
      // B7 (2.72.0): the form filled from the target site's `.env`, from a site's page or its Project environment's.
      // The core reads the file and keeps the password; nothing is saved until the user presses Save.
      id: 'database.connectionFromEnv',
      title: 'connections.command.fromEnv',
      category: 'connections.category',
      icon: FileCode,
      palette: false,
      handoff: {
        kinds: [{ applet: 'sites', kind: 'site' }],
        describe: (_payload, t) => t('connections.handoff.fromEnv'),
      },
      run: async (args) => {
        const { targetId } = args as HandoffArgs;
        if (targetId !== undefined) await fillFromEnv(feature(), { siteId: targetId });
      },
    },
    {
      // 2.84.0 (workflow 5): the form filled from the root `.env` of the envelope's Project, from the Project page's
      // `.env` notice. The core reads the file and keeps the password; nothing is saved until the user presses Save,
      // which links the connection to the Project's Local environment. Without a Project it does nothing.
      id: 'database.createConnectionFromEnv',
      title: 'connections.command.fromProjectEnv',
      category: 'connections.category',
      icon: FileCode,
      palette: false,
      handoff: { kinds: [], describe: (_payload, t) => t('connections.handoff.fromProjectEnv') },
      run: async (args) => {
        const { projectId } = (args ?? {}) as Partial<HandoffArgs>;
        if (projectId !== undefined) await fillFromEnv(feature(), { projectId });
      },
    },
    {
      id: 'connections.edit',
      title: 'connections.command.edit',
      category: 'connections.category',
      // From the palette it edits the active connection; menus pass the row's.
      run: (args, { context }) => {
        const connectionId =
          (args as { connectionId?: string } | undefined)?.connectionId ?? context['connection.id'];
        if (connectionId) useConnectionsUiStore().openForm({ connectionId });
      },
    },
    {
      id: 'connections.open',
      title: 'connections.command.open',
      category: 'connections.category',
      icon: Plug,
      palette: false,
      run: (args) => {
        const { connectionId, newWindow, background } = (args ?? {}) as {
          connectionId?: string;
          newWindow?: boolean;
          background?: boolean;
        };
        return openConnection(feature(), connectionIdOf({ connectionId }, null), {
          newWindow: newWindow === true,
          background: background === true,
        });
      },
    },
    {
      // A hand-off from the Project overview (suite integration §5.5): opens a connection linked to an environment.
      id: 'database.openEnvironmentConnection',
      title: 'connections.command.openEnvironmentConnection',
      category: 'connections.category',
      icon: Plug,
      palette: false,
      handoff: { kinds: [{ applet: 'database', kind: 'connection' }] },
      // "connect" in the palette (suite principles §5.4): the environment's connection.
      verb: { phrase: 'connections.verb.connect', needs: { applet: 'database', kind: 'connection' } },
      run: (args) => openEnvironmentConnection(feature(), (args ?? { payload: {} }) as HandoffArgs),
    },
    {
      // Local sites design §9.4: `sites` opens a branch's database on the connection its run used, and a link may too.
      // It isn't one of the Project overview's actions: openEnvironmentConnection is its Connect.
      id: 'database.openConnection',
      title: 'connections.command.openConnection',
      category: 'connections.category',
      icon: Plug,
      palette: false,
      handoff: {
        kinds: [],
        describe: (payload, t) => {
          const { database } = payload as OpenConnectionPayload;
          return database === undefined
            ? t('connections.handoff.open')
            : t('connections.handoff.openDatabase', { database });
        },
      },
      run: (args) => {
        const envelope = (args ?? { payload: {} }) as HandoffArgs<OpenConnectionPayload>;
        return openEnvironmentConnection(feature(), envelope, envelope.payload.database);
      },
    },
    {
      id: 'connections.openInNewWindow',
      title: 'connections.command.openInNewWindow',
      category: 'connections.category',
      palette: false,
      run: (args) =>
        openConnection(feature(), connectionIdOf(args as { connectionId?: string } | undefined, null), {
          newWindow: true,
        }),
    },
    {
      id: 'connections.close',
      title: 'connections.command.close',
      category: 'connections.category',
      icon: Unplug,
      // From the palette and the Connection menu it closes the window's connection; menus may pass the row's.
      ...gate([(context) => context['connection.id'] !== null, 'connections.whyNot.noConnection']),
      run: (args, { context }) =>
        closeConnection(
          feature(),
          connectionIdOf(args as { connectionId?: string } | undefined, context['connection.id']),
        ),
    },
    {
      id: 'connections.quickConnect',
      title: 'connections.command.quickConnect',
      category: 'connections.category',
      icon: Link,
      run: (args) => quickConnect(feature(), (args as { url?: string } | undefined)?.url),
    },
    {
      id: 'connections.manageKnownHosts',
      title: 'connections.command.manageKnownHosts',
      category: 'connections.category',
      icon: KeyRound,
      run: () => {
        useConnectionsUiStore().knownHosts = true;
      },
    },
    {
      id: 'connections.duplicate',
      title: 'connections.command.duplicate',
      category: 'connections.category',
      icon: Copy,
      when: hasConnection,
      run: (args, { context }) => connectionActions(feature()).duplicate(connectionArg(args, context)),
    },
    {
      id: 'connections.delete',
      title: 'connections.command.delete',
      category: 'connections.category',
      icon: Trash2,
      when: hasConnection,
      run: async (args, { context }) => {
        const connection = useConnectionsStore().byId(connectionArg(args, context));
        if (connection) await connectionActions(feature()).remove(connection);
      },
    },
    {
      id: 'connections.moveToGroup',
      title: 'connections.command.moveToGroup',
      category: 'connections.category',
      icon: FolderInput,
      when: hasConnection,
      run: (args, { context }) =>
        moveToGroup(
          feature(),
          connectionArg(args, context),
          (args as { groupId?: string } | undefined)?.groupId,
        ),
    },
    {
      id: 'connections.newGroup',
      title: 'connections.command.newGroup',
      category: 'connections.category',
      icon: FolderPlus,
      run: (args) =>
        connectionActions(feature()).newGroup((args as { parentId?: string } | undefined)?.parentId ?? null),
    },
    {
      id: 'connections.exportFile',
      title: 'connections.command.exportFile',
      category: 'connections.category',
      icon: Download,
      // With nothing to export it's off, saying why, in the File menu and the palette (hunt 5, design question 12).
      ...gate([
        () => useConnectionsStore().connections.length > 0,
        'connections.whyNot.noConnectionsToExport',
      ]),
      run: (args) =>
        connectionActions(feature()).exportFile(
          (args as { ids?: string[] } | undefined)?.ids ?? useConnectionsStore().connections.map((c) => c.id),
        ),
    },
    {
      id: 'connections.importFile',
      title: 'connections.command.importFile',
      category: 'connections.category',
      icon: Upload,
      run: () => connectionActions(feature()).importFile(),
    },
  ],
  menus: [
    { menu: 'app.file', command: 'connections.new', group: '1-connections', order: 1 },
    { menu: 'app.file', command: 'connections.quickConnect', group: '1-connections', order: 2 },
    { menu: 'app.connection', command: 'connections.close', group: '1-connection' },
    { menu: 'app.file', command: 'connections.newGroup', group: '1-connections', order: 3 },
    { menu: 'app.file', command: 'connections.importFile', group: '6-connections-file', order: 1 },
    { menu: 'app.file', command: 'connections.exportFile', group: '6-connections-file', order: 2 },
    { menu: 'app.connection', command: 'connections.duplicate', group: '8-manage', order: 1 },
    { menu: 'app.connection', command: 'connections.moveToGroup', group: '8-manage', order: 2 },
    { menu: 'app.connection', command: 'connections.delete', group: '8-manage', order: 3 },
    { menu: 'app.connection', command: 'connections.manageKnownHosts', group: '9-ssh' },
    { menu: 'welcomeActions', command: 'connections.manageKnownHosts', group: '2-ssh' },
    {
      menu: 'connectionContext',
      command: 'connections.open',
      title: 'connections.tree.connect',
      args: targetConnection,
      when: hasTarget,
      group: '1-open',
      order: 1,
    },
    {
      menu: 'connectionContext',
      command: 'connections.openInNewWindow',
      args: targetConnection,
      when: hasTarget,
      group: '1-open',
      order: 2,
    },
    {
      menu: 'connectionContext',
      command: 'connections.close',
      args: targetConnection,
      when: targetIsOpenHere,
      group: '1-open',
      order: 3,
    },
    {
      menu: 'connectionContext',
      command: 'connections.edit',
      title: 'connections.tree.edit',
      args: targetConnection,
      when: hasTarget,
      group: '2-edit',
    },
  ],
  setup(ctx) {
    shared = ctx;
    const stopPrompts = listenForPrompts(ctx);
    // Home's row for the database applet (UI design pass §3).
    const removeTool = registerHomeTool(ctx);
    // Search's connections (UI-19).
    const removeSearch = registerSearch(ctx);
    return () => {
      removeSearch();
      removeTool();
      stopPrompts();
      if (shared === ctx) shared = null;
    };
  },
});
