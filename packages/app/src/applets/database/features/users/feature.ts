import { ClipboardCheck, RefreshCw, ShieldCheck, UserPlus, UsersRound } from '@lucide/vue';
import type { ObjectRef, PrincipalRef } from '@suite/contracts';

import {
  defineFeature,
  type ContextKeys,
  type FeatureContext,
  type MenuContext,
  type TabOf,
} from '#app/shell/types';
import { DEFAULT_PAYLOAD, type UsersDialog, type UsersPayload } from './composables/tab';
import { targetOf } from './composables/matrix';
import { disposeUsersTab, disposeUsersTabs, findUsersTab } from './stores/users';

// Users & roles (WP 5.11): a server's accounts, their attributes, memberships, settings and privileges, changed by
// staging edits and applying them as one reviewed batch through the safety gate. One tab per connection (users.open),
// shown only when the driver lists accounts (feature `principals`). The explorer's object menu offers "Privileges…" on
// the objects the matrix grants on.

export const USERS_TAB_TYPE = 'users';

let feature: FeatureContext | null = null;

const features = (c: Pick<ContextKeys, 'connection.capabilities'>) =>
  c['connection.capabilities']?.features ?? [];
const listsAccounts = (c: Pick<ContextKeys, 'connection.capabilities'>): boolean =>
  features(c).includes('principals');
const canOpen = (c: ContextKeys): boolean => c['connection.id'] !== null && listsAccounts(c);
const onUsersTab = (c: ContextKeys): boolean => c['tab.type'] === USERS_TAB_TYPE;
const changesAccounts = (c: ContextKeys): boolean => onUsersTab(c) && features(c).includes('securityDdl');
const targetIsOpenHere = (c: MenuContext): boolean =>
  c.target?.connectionId !== undefined && c.target.connectionId === c['connection.id'] && listsAccounts(c);
const objectHasPrivileges = (c: MenuContext): boolean => {
  const ref = c.target?.ref;
  return (
    ref !== undefined &&
    ref.connectionId === c['connection.id'] &&
    features(c).includes('privileges') &&
    targetOf(ref) !== null
  );
};

export interface OpenUsersArgs {
  connectionId?: string;
  principal?: PrincipalRef;
  object?: ObjectRef;
}

/** Focuses the connection's Users & roles tab, opening it the first time, on an account or an object's privileges. */
async function openUsers(ctx: FeatureContext, args: OpenUsersArgs | undefined): Promise<string | null> {
  const active = ctx.context.get('connection.id');
  const connectionId = args?.connectionId ?? args?.object?.connectionId ?? active;
  if (connectionId === null) return null;
  if (connectionId !== active && ctx.commands.exists('connections.open'))
    await ctx.commands.execute('connections.open', { connectionId });
  const patch: Partial<UsersPayload> = {
    ...(args?.principal ? { selected: args.principal, view: 'attributes' as const } : {}),
    ...(args?.object
      ? {
          object: args.object,
          mode: 'byObject' as const,
          view: 'privileges' as const,
          // The matrix reads the object's own database's grants.
          database: args.object.kind === 'database' ? args.object.name : args.object.database,
        }
      : {}),
  };
  const open = ctx.tabs.find((tab) => tab.type === USERS_TAB_TYPE && tab.connectionId === connectionId);
  if (open) {
    const state = findUsersTab(open.id);
    if (args?.object) void state?.setScope(patch);
    else state?.update(patch);
    return ctx.tabs.open(open, { replaceId: open.id });
  }
  return ctx.tabs.open({
    type: USERS_TAB_TYPE,
    title: ctx.i18n.t('users.tab.title'),
    connectionId,
    pinned: false,
    payload: { ...DEFAULT_PAYLOAD, ...patch },
  });
}

/** Shows a dialog on the Users & roles tab on screen. */
function showDialog(dialog: UsersDialog): void {
  const tab = feature?.tabs.active();
  const state = tab ? findUsersTab(tab.id) : null;
  if (state) state.dialog.value = dialog;
}

const refresh = (): Promise<void> | undefined => {
  const tab = feature?.tabs.active();
  return tab ? findUsersTab(tab.id)?.refresh() : undefined;
};

export default defineFeature({
  id: 'users',
  tabTypes: [
    {
      type: USERS_TAB_TYPE,
      component: () => import('./components/UsersTab.vue'),
      icon: UsersRound,
      // The app's own words, so in the interface language (WP 5.22).
      title: (tab: TabOf<UsersPayload>) => feature?.i18n.t('users.tab.title') ?? tab.title,
      onClose: (tab: TabOf<UsersPayload>) => disposeUsersTab(tab.id),
    },
  ],
  commands: [
    {
      id: 'users.open',
      title: 'users.command.open',
      category: 'users.category',
      keywords: 'users.keywords.open',
      icon: UsersRound,
      when: canOpen,
      run: (args: OpenUsersArgs | undefined) => (feature ? openUsers(feature, args) : null),
    },
    {
      id: 'users.privileges',
      title: 'users.command.privileges',
      category: 'users.category',
      icon: ShieldCheck,
      palette: false,
      when: (c) => c['connection.id'] !== null && features(c).includes('privileges'),
      run: (args: { ref?: ObjectRef } | undefined) =>
        feature && args?.ref ? openUsers(feature, { object: args.ref }) : null,
    },
    {
      id: 'users.refresh',
      title: 'users.command.refresh',
      category: 'users.category',
      icon: RefreshCw,
      keybinding: { key: 'Mod+R' },
      when: onUsersTab,
      run: refresh,
    },
    {
      // F5 refreshes too on Windows and Linux (spec 03 §7.2); a binding holds one chord.
      id: 'users.refreshF5',
      title: 'users.command.refresh',
      category: 'users.category',
      keybinding: { win: 'F5', linux: 'F5' },
      palette: false,
      when: onUsersTab,
      run: refresh,
    },
    {
      id: 'users.review',
      title: 'users.command.review',
      category: 'users.category',
      icon: ClipboardCheck,
      keybinding: { key: 'Mod+S' },
      when: changesAccounts,
      run: () => showDialog('review'),
    },
    {
      id: 'users.newUser',
      title: 'users.command.newUser',
      category: 'users.category',
      icon: UserPlus,
      when: changesAccounts,
      run: () => showDialog('newUser'),
    },
    {
      id: 'users.newRole',
      title: 'users.command.newRole',
      category: 'users.category',
      icon: UserPlus,
      when: changesAccounts,
      run: () => showDialog('newRole'),
    },
    {
      id: 'users.fromTemplate',
      title: 'users.command.fromTemplate',
      category: 'users.category',
      icon: UserPlus,
      when: changesAccounts,
      run: () => showDialog('template'),
    },
  ],
  menus: [
    { menu: 'app.connection', command: 'users.open', group: '5-server', order: 2 },
    {
      menu: 'connectionContext',
      command: 'users.open',
      args: (c) => ({ connectionId: c.target?.connectionId }),
      when: targetIsOpenHere,
      group: '3-server',
      order: 2,
    },
    {
      menu: 'objectContext',
      command: 'users.privileges',
      args: (c) => ({ ref: c.target?.ref }),
      when: objectHasPrivileges,
      group: '6-users',
      order: 1,
    },
  ],
  setup(ctx) {
    feature = ctx;
    return () => {
      feature = null;
      disposeUsersTabs();
    };
  },
});
