import { Activity, RefreshCw } from '@lucide/vue';
import type { KillMode, ServerProcess } from '@suite/contracts';

import {
  defineFeature,
  type ContextKeys,
  type FeatureContext,
  type HandoffArgs,
  type MenuContext,
  type TabOf,
} from '#app/shell/types';
import { copyQuery, explainProcess, killSession, openInQueryTab } from './composables/actions';
import { DEFAULT_PAYLOAD, type ServerActivityPayload } from './composables/tab';
import { disposeActivityTab, disposeActivityTabs, findActivityTab } from './stores/activity';

// Server activity (WP 5.10): what runs on the connection's server right now, its locks, status and variables, and
// stopping a query or a session through the safety gate. One tab per connection (serverActivity.open), shown only
// when the driver lists sessions (feature `processList`). The row actions are in the palette too, for the selected
// session of the tab on screen.

export const ACTIVITY_TAB_TYPE = 'serverActivity';

let feature: FeatureContext | null = null;

const listsSessions = (c: Pick<ContextKeys, 'connection.capabilities'>): boolean =>
  c['connection.capabilities']?.features?.includes('processList') ?? false;
const canOpen = (c: ContextKeys): boolean => c['connection.id'] !== null && listsSessions(c);
const onActivityTab = (c: ContextKeys): boolean => c['tab.type'] === ACTIVITY_TAB_TYPE;
const targetIsOpenHere = (c: MenuContext): boolean =>
  c.target?.connectionId !== undefined && c.target.connectionId === c['connection.id'] && listsSessions(c);

/** Focuses the connection's Server activity tab, opening it the first time. */
async function openActivity(
  ctx: FeatureContext,
  args: { connectionId?: string } | undefined,
): Promise<string | null> {
  const active = ctx.context.get('connection.id');
  const connectionId = args?.connectionId ?? active;
  if (connectionId === null) return null;
  if (connectionId !== active && ctx.commands.exists('connections.open'))
    await ctx.commands.execute('connections.open', { connectionId });
  const open = ctx.tabs.find((tab) => tab.type === ACTIVITY_TAB_TYPE && tab.connectionId === connectionId);
  // Opening a tab in place of itself focuses it, keeping its state.
  if (open) return ctx.tabs.open(open, { replaceId: open.id });
  return ctx.tabs.open({
    type: ACTIVITY_TAB_TYPE,
    title: ctx.i18n.t('serverActivity.tab.title'),
    connectionId,
    pinned: false,
    payload: { ...DEFAULT_PAYLOAD },
  });
}

/**
 * The hand-off database.openServerActivity (server observability, contract 2.64.0): the monitor applet's way here from a
 * database service it found on a server. The connection the link names, else the one linked to the envelope's Project
 * environment; without exactly one, the Project overview there, to pick or link one, as database.openEnvironmentConnection
 * does. It opens the tab, which reads the process list, and nothing else runs.
 */
async function openFromHandoff(ctx: FeatureContext, args: HandoffArgs): Promise<unknown> {
  const { projectId, environmentKey, targetId } = args;
  if (targetId !== undefined) return openActivity(ctx, { connectionId: targetId });
  if (projectId === undefined || environmentKey === undefined) return null;
  const { links } = await ctx.core.projects.resolve({ projectId, environmentKey });
  const linked = links.filter((link) => link.applet === 'database' && link.kind === 'connection');
  const [only] = linked;
  if (linked.length === 1 && only !== undefined) return openActivity(ctx, { connectionId: only.targetId });
  return ctx.commands.execute('projects.showOverview', { projectId, environmentKey });
}

/** The selected session of the Server activity tab on screen, for the palette's row actions. */
function selectedSession(): { ctx: FeatureContext; connectionId: string; process: ServerProcess } | null {
  const tab = feature?.tabs.active();
  const state = tab ? findActivityTab(tab.id) : null;
  const process = state?.selected.value ?? null;
  return feature && state && process ? { ctx: feature, connectionId: state.connectionId, process } : null;
}

async function kill(mode: KillMode): Promise<void> {
  const found = selectedSession();
  if (!found) return;
  const outcome = await killSession(found.ctx, { ...found, mode });
  if (outcome !== 'cancelled') await findActivityTab(found.ctx.tabs.active()?.id ?? '')?.refresh();
}

const refresh = (): Promise<void> | undefined => {
  const tab = feature?.tabs.active();
  return tab ? findActivityTab(tab.id)?.refresh() : undefined;
};

export default defineFeature({
  id: 'server-activity',
  tabTypes: [
    {
      type: ACTIVITY_TAB_TYPE,
      component: () => import('./components/ServerActivityTab.vue'),
      icon: Activity,
      // The app's own words, so in the interface language (WP 5.22).
      title: (tab: TabOf<ServerActivityPayload>) => feature?.i18n.t('serverActivity.tab.title') ?? tab.title,
      onClose: (tab: TabOf<ServerActivityPayload>) => disposeActivityTab(tab.id),
    },
  ],
  commands: [
    {
      id: 'serverActivity.open',
      title: 'serverActivity.command.open',
      category: 'serverActivity.category',
      keywords: 'serverActivity.keywords.open',
      icon: Activity,
      when: canOpen,
      run: (args: { connectionId?: string } | undefined) => (feature ? openActivity(feature, args) : null),
    },
    {
      id: 'database.openServerActivity',
      title: 'serverActivity.command.open',
      category: 'serverActivity.category',
      icon: Activity,
      palette: false,
      handoff: {
        kinds: [{ applet: 'database', kind: 'connection' }],
        describe: (_payload, t) => t('serverActivity.handoff.open'),
      },
      run: (args) => (feature ? openFromHandoff(feature, (args ?? { payload: {} }) as HandoffArgs) : null),
    },
    {
      id: 'serverActivity.refresh',
      title: 'serverActivity.command.refresh',
      category: 'serverActivity.category',
      icon: RefreshCw,
      keybinding: { key: 'Mod+R' },
      when: onActivityTab,
      run: refresh,
    },
    {
      // F5 refreshes too on Windows and Linux (spec 03 §7.2); a binding holds one chord.
      id: 'serverActivity.refreshF5',
      title: 'serverActivity.command.refresh',
      category: 'serverActivity.category',
      keybinding: { win: 'F5', linux: 'F5' },
      palette: false,
      when: onActivityTab,
      run: refresh,
    },
    {
      id: 'serverActivity.copyQuery',
      title: 'serverActivity.command.copyQuery',
      category: 'serverActivity.category',
      when: onActivityTab,
      run: async () => {
        const found = selectedSession();
        if (found) await copyQuery(found.ctx, found.process);
      },
    },
    {
      id: 'serverActivity.openInQueryTab',
      title: 'serverActivity.command.openInQueryTab',
      category: 'serverActivity.category',
      when: onActivityTab,
      run: async () => {
        const found = selectedSession();
        if (found) await openInQueryTab(found.ctx, found.connectionId, found.process);
      },
    },
    {
      id: 'serverActivity.explain',
      title: 'serverActivity.command.explain',
      category: 'serverActivity.category',
      when: (c) =>
        onActivityTab(c) && (c['connection.capabilities']?.features?.includes('explainPlan') ?? false),
      run: async () => {
        const found = selectedSession();
        if (found) await explainProcess(found.ctx, found.connectionId, found.process);
      },
    },
    {
      id: 'serverActivity.cancelQuery',
      title: 'serverActivity.command.cancelQuery',
      category: 'serverActivity.category',
      when: (c) =>
        onActivityTab(c) && (c['connection.capabilities']?.features?.includes('killProcess') ?? false),
      run: () => kill('query'),
    },
    {
      id: 'serverActivity.endSession',
      title: 'serverActivity.command.endSession',
      category: 'serverActivity.category',
      when: (c) =>
        onActivityTab(c) && (c['connection.capabilities']?.features?.includes('killProcess') ?? false),
      run: () => kill('connection'),
    },
  ],
  menus: [
    { menu: 'app.connection', command: 'serverActivity.open', group: '5-server', order: 1 },
    {
      menu: 'connectionContext',
      command: 'serverActivity.open',
      args: (c) => ({ connectionId: c.target?.connectionId }),
      when: targetIsOpenHere,
      group: '3-server',
      order: 1,
    },
  ],
  setup(ctx) {
    feature = ctx;
    return () => {
      feature = null;
      disposeActivityTabs();
    };
  },
});
