import type { MonitorServerTab } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

// Where the monitor applet is (monitor applet design §5.1): the overview, or a server's page at a tab, an error group
// or an alert. The servers feature draws the page from this payload; it moves by running monitor.* commands, which
// land here, so neither feature imports the other.

export interface MonitorShown {
  serverId: string;
  tab: MonitorServerTab;
  /** An error group's page, nested under Errors. */
  groupId: string | null;
  /** An alert's page. */
  alertId: string | null;
}

export const useMonitorUiStore = defineStore('monitor.ui', () => {
  const shown = shallowRef<MonitorShown | null>(null);
  /** The Watch a server dialog. */
  const watching = shallowRef(false);

  function overview(): void {
    shown.value = null;
  }
  function openServer(serverId: string, tab: MonitorServerTab = 'health'): void {
    shown.value = { serverId, tab, groupId: null, alertId: null };
  }
  function openGroup(serverId: string, groupId: string): void {
    shown.value = { serverId, tab: 'errors', groupId, alertId: null };
  }
  function openAlert(serverId: string, alertId: string): void {
    shown.value = {
      serverId,
      tab: shown.value?.serverId === serverId ? shown.value.tab : 'health',
      groupId: null,
      alertId,
    };
  }

  return { shown, watching, overview, openServer, openGroup, openAlert };
});
