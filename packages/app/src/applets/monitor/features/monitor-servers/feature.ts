import { Activity } from '@lucide/vue';

import { defineFeature, type TabOf } from '#app/shell/types';
import { attachServers } from './composables/context';
import { useMonitorServerStore } from './stores/server';

// A watched server's page (monitor applet design §5.3): its header and alert strip, then Health, Services, Logs,
// Errors (with an error group's page nested under it) and Updates, and an alert's page. The shell shows a later
// applet only through its welcome view, so the overview feature's view draws this tab type through the registry.

export interface ServerPagePayload {
  serverId: string;
  tab: 'health' | 'services' | 'logs' | 'errors' | 'updates';
  groupId: string | null;
  alertId: string | null;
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
  ],
  setup(ctx) {
    const stops = [attachServers(ctx), useMonitorServerStore().listen(ctx)];
    return () => {
      for (const stop of stops.reverse()) stop();
    };
  },
});
