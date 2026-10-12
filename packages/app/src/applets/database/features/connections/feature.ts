import { ftError } from '@suite/contracts';
import { KeyRound, Link, Plug, Plus, Unplug } from '@lucide/vue';

import { defineFeature, type FeatureContext, type MenuContext } from '../../../../shell/types';
import { closeConnection } from './composables/close';
import { openConnection } from './composables/open';
import { listenForPrompts } from './composables/prompts';
import { quickConnect } from './composables/quick-connect';
import { useConnectionsUiStore } from './stores/ui';

// The connections feature (WP 1.11): the Database welcome view, the connection form, opening connections, the
// prompt dialogs the core relies on, the known-hosts manager and quick connect. See README.md.

let shared: FeatureContext | null = null;
/** The feature context `setup` received; commands run outside components. */
function feature(): FeatureContext {
  if (!shared) throw ftError('INTERNAL', 'The connections feature is not set up');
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
  if (!id) throw ftError('INVALID_INPUT', 'No connection was given');
  return id;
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
        const { connectionId, newWindow } = (args ?? {}) as { connectionId?: string; newWindow?: boolean };
        return openConnection(feature(), connectionIdOf({ connectionId }, null), {
          newWindow: newWindow === true,
        });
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
      when: (context) => context['connection.id'] !== null,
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
  ],
  menus: [
    { menu: 'app.file', command: 'connections.new', group: '1-connections', order: 1 },
    { menu: 'app.file', command: 'connections.quickConnect', group: '1-connections', order: 2 },
    { menu: 'app.connection', command: 'connections.close', group: '1-connection' },
    { menu: 'app.connection', command: 'connections.manageKnownHosts', group: '9-ssh' },
    {
      menu: 'welcomeActions',
      command: 'connections.importExternal',
      title: 'connections.welcome.importExternal',
      group: '1-import',
    },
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
    return () => {
      stopPrompts();
      if (shared === ctx) shared = null;
    };
  },
});
