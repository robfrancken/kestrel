import { Activity, Package, ShieldAlert } from '@lucide/vue';
import type { MonitorServerTab } from '@suite/contracts';

import { defineFeature, type TabOf } from '#app/shell/types';
import { attachServers } from './composables/context';
import { useMonitorSecurityStore } from './stores/security';
import { useMonitorServerStore } from './stores/server';

// A watched server's page (monitor applet design §5.3): its header and alert strip, then Health, Services, Logs,
// Errors (with an error group's page nested under it), Updates and Security, and an alert's page. Phase 2 adds a
// Project's Dependencies page and a vulnerability finding's page. The shell shows a later applet only through its
// welcome view, so the overview feature's view draws these tab types through the registry.

export interface ServerPagePayload {
  serverId: string;
  tab: MonitorServerTab;
  groupId: string | null;
  alertId: string | null;
}

/** monitor.openDependencies: the envelope's Project. */
export interface DependenciesPagePayload {
  projectId: string;
}

/** monitor.openVulnerability: one finding, wherever it was found. */
export interface VulnerabilityPagePayload {
  findingId: string;
}

export default defineFeature({
  id: 'monitor-servers',
  tabTypes: [
    {
      type: 'monitor.server',
      component: () => import('./components/ServerPage.vue'),
      icon: Activity,
      title: (tab: TabOf<ServerPagePayload>) => tab.title,
    },
    {
      type: 'monitor.dependencies',
      component: () => import('./components/DependenciesPage.vue'),
      icon: Package,
      title: (tab: TabOf<DependenciesPagePayload>) => tab.title,
    },
    {
      type: 'monitor.vulnerability',
      component: () => import('./components/VulnerabilityPage.vue'),
      icon: ShieldAlert,
      title: (tab: TabOf<VulnerabilityPagePayload>) => tab.title,
    },
  ],
  setup(ctx) {
    const stops = [
      attachServers(ctx),
      useMonitorServerStore().listen(ctx),
      useMonitorSecurityStore().listen(ctx),
    ];
    return () => {
      for (const stop of stops.reverse()) stop();
    };
  },
});
