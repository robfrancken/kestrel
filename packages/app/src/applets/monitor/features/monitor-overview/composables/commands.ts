import { Activity, Package, Plus, RefreshCw, ShieldCheck } from '@lucide/vue';
import type { MonitorServerTab } from '@suite/contracts';

import type { CommandDefinition, HandoffArgs } from '#app/shell/types';
import { useMonitorServersStore } from '../stores/servers';
import { useMonitorUiStore } from '../stores/ui';
import { overviewContext } from './context';

// The monitor applet's commands (monitor applet design §5.6) and its hand-offs (§4.13): monitor.openServer,
// monitor.openAlert and monitor.openErrorGroup only open a page; none acts on arrival (a check, a snooze or a status
// change waits for the user). Commands are active only while the applet is on screen (spec 03 §7.1).

type Envelope<P> = Partial<HandoffArgs<P>> | undefined;

function openServer(args: Envelope<{ serverId: string; tab?: MonitorServerTab }>): void {
  const payload = args?.payload;
  if (payload?.serverId !== undefined)
    useMonitorUiStore().openServer(payload.serverId, payload.tab ?? 'health');
}

/** An alert's page: its server is read from the alerts already listed, else asked for. */
async function openAlert(args: Envelope<{ alertId: string }>): Promise<void> {
  const alertId = args?.payload?.alertId;
  if (alertId === undefined) return;
  const store = useMonitorServersStore();
  let alert = store.alerts.find((a) => a.alertId === alertId);
  if (!alert) {
    const page = await overviewContext().core.monitor.alerts.list({});
    alert = page.alerts.find((a) => a.alertId === alertId);
  }
  if (alert) useMonitorUiStore().openAlert(alert.serverId, alertId);
}

async function openErrorGroup(args: Envelope<{ groupId: string }>): Promise<void> {
  const groupId = args?.payload?.groupId;
  if (groupId === undefined) return;
  const group = await overviewContext().core.monitor.errors.get({ groupId });
  useMonitorUiStore().openGroup(group.serverId, groupId);
}

/** A finding's page: the hand-off names only the finding, which knows its package but not its server. */
function openVulnerability(args: Envelope<{ findingId: string }>): void {
  const findingId = args?.payload?.findingId;
  if (findingId !== undefined) useMonitorUiStore().openVulnerability(findingId);
}

/** The envelope's Project's dependencies, else the open Project's; without one, the overview says why. */
function openDependencies(args: Envelope<Record<string, never>>): void {
  const projectId = args?.projectId ?? useMonitorServersStore().projectId;
  if (projectId) {
    useMonitorUiStore().openDependencies(projectId);
    return;
  }
  const { toasts, i18n } = overviewContext();
  toasts.show({ kind: 'info', title: i18n.t('monitor.dependencies.noProject') });
}

/** Scan now: the server or the Project on screen, else every watched server this window shows. */
async function scanNow(): Promise<void> {
  const { core } = overviewContext();
  const ui = useMonitorUiStore();
  if (ui.page?.kind === 'dependencies') {
    await core.monitor.scans.run({ projectId: ui.page.projectId });
    return;
  }
  const ids = ui.shown
    ? [ui.shown.serverId]
    : useMonitorServersStore().watched.map((server) => server.serverId);
  await Promise.all(ids.map((serverId) => core.monitor.scans.run({ serverId })));
}

/** Check now: the server on screen, else every watched one this window shows. */
async function checkNow(): Promise<void> {
  const { core } = overviewContext();
  const shown = useMonitorUiStore().shown;
  const ids = shown ? [shown.serverId] : useMonitorServersStore().watched.map((server) => server.serverId);
  await Promise.all(ids.map((serverId) => core.monitor.servers.check({ serverId })));
}

export function overviewCommands(): CommandDefinition<unknown>[] {
  return [
    {
      id: 'monitor.openOverview',
      title: 'monitor.command.openOverview',
      category: 'monitor.category',
      icon: Activity,
      // Read afresh: Stop watching and Delete local data, on a server's page, send no broadcast.
      run: () => {
        useMonitorUiStore().overview();
        return useMonitorServersStore().load();
      },
    },
    {
      id: 'monitor.watchServer',
      title: 'monitor.command.watchServer',
      category: 'monitor.category',
      icon: Plus,
      run: () => void (useMonitorUiStore().watching = true),
    },
    {
      // No default shortcut; rebindable (§5.6).
      id: 'monitor.checkNow',
      title: 'monitor.command.checkNow',
      category: 'monitor.category',
      icon: RefreshCw,
      run: () => checkNow(),
    },
    {
      id: 'monitor.openServer',
      title: 'monitor.command.openServer',
      category: 'monitor.category',
      icon: Activity,
      palette: false,
      handoff: { kinds: [], describe: (_payload, t) => t('monitor.handoff.openServer') },
      run: (args) => openServer(args as Envelope<{ serverId: string; tab?: MonitorServerTab }>),
    },
    {
      id: 'monitor.openAlert',
      title: 'monitor.command.openAlert',
      category: 'monitor.category',
      icon: Activity,
      palette: false,
      handoff: { kinds: [], describe: (_payload, t) => t('monitor.handoff.openAlert') },
      run: (args) => openAlert(args as Envelope<{ alertId: string }>),
    },
    {
      id: 'monitor.openErrorGroup',
      title: 'monitor.command.openErrorGroup',
      category: 'monitor.category',
      icon: Activity,
      palette: false,
      handoff: { kinds: [], describe: (_payload, t) => t('monitor.handoff.openErrorGroup') },
      run: (args) => openErrorGroup(args as Envelope<{ groupId: string }>),
    },
    {
      id: 'monitor.openVulnerability',
      title: 'monitor.command.openVulnerability',
      category: 'monitor.category',
      icon: ShieldCheck,
      palette: false,
      handoff: { kinds: [], describe: (_payload, t) => t('monitor.handoff.openVulnerability') },
      run: (args) => openVulnerability(args as Envelope<{ findingId: string }>),
    },
    {
      id: 'monitor.openDependencies',
      title: 'monitor.command.openDependencies',
      category: 'monitor.category',
      icon: Package,
      handoff: { kinds: [], describe: (_payload, t) => t('monitor.handoff.openDependencies') },
      run: (args) => openDependencies(args as Envelope<Record<string, never>>),
    },
    {
      // "check vulnerabilities" in the palette (§4.14); no default shortcut.
      id: 'monitor.scanNow',
      title: 'monitor.command.scanNow',
      category: 'monitor.category',
      icon: ShieldCheck,
      keywords: 'monitor.command.scanNowKeywords',
      run: () => scanNow(),
    },
  ];
}
