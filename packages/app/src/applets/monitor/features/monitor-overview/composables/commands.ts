import { Activity, Plus, RefreshCw } from '@lucide/vue';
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
  ];
}
