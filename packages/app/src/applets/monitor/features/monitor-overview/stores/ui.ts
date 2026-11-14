import type { MonitorServerTab } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

// Where the monitor applet is (monitor applet design §5.1): the overview, a server's page at a tab, an error group or
// an alert, or (Phase 2) a Project's Dependencies or a vulnerability finding's page. The servers feature draws each
// page from this payload; it moves by running monitor.* commands, which land here, so neither feature imports the
// other.

export interface MonitorShown {
  serverId: string;
  tab: MonitorServerTab;
  /** An error group's page, nested under Errors. */
  groupId: string | null;
  /** An alert's page. */
  alertId: string | null;
}

/** A page that isn't a server's: a Project's Dependencies, or one finding. */
export type MonitorPage =
  { kind: 'dependencies'; projectId: string } | { kind: 'vulnerability'; findingId: string };

export const useMonitorUiStore = defineStore('monitor.ui', () => {
  const shown = shallowRef<MonitorShown | null>(null);
  const page = shallowRef<MonitorPage | null>(null);
  /** The Watch a server dialog. */
  const watching = shallowRef(false);

  function show(server: MonitorShown | null, other: MonitorPage | null = null): void {
    [shown.value, page.value] = [server, other];
  }
  function overview(): void {
    show(null);
  }
  function openServer(serverId: string, tab: MonitorServerTab = 'health'): void {
    show({ serverId, tab, groupId: null, alertId: null });
  }
  function openGroup(serverId: string, groupId: string): void {
    show({ serverId, tab: 'errors', groupId, alertId: null });
  }
  function openAlert(serverId: string, alertId: string): void {
    show({
      serverId,
      tab: shown.value?.serverId === serverId ? shown.value.tab : 'health',
      groupId: null,
      alertId,
    });
  }
  function openDependencies(projectId: string): void {
    show(null, { kind: 'dependencies', projectId });
  }
  function openVulnerability(findingId: string): void {
    show(null, { kind: 'vulnerability', findingId });
  }

  return {
    shown,
    page,
    watching,
    overview,
    openServer,
    openGroup,
    openAlert,
    openDependencies,
    openVulnerability,
  };
});
