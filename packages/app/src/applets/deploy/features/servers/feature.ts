import { Server } from '@lucide/vue';
import type {
  DeployRungInfo,
  ProvisionModuleId,
  ServerChangeWarning,
  ServerOperation,
} from '@suite/contracts';

import { defineFeature, type TabOf } from '#app/shell/types';
import { attachServers } from './composables/context';
import { useBackupsStore } from './stores/backups';
import { useHeartbeatsStore } from './stores/heartbeats';
import { useJobsStore } from './stores/jobs';
import { useServerPageStore } from './stores/page';
import { useProvisionRunsStore } from './stores/runs';

// The Server page (deploy Phase 2 plan §3.1–§3.5, PR 14; design §4.1): a saved Server's probe, what {applet.deploy}
// manages on it, its jobs, and Review changes. The shell shows a later applet only through its welcome view, so the
// deploys feature's workbench hosts the page: it renders this tab type through the shell's registry when
// deploy.openServer asks, and neither feature imports the other. See README.md.

export interface ServerPagePayload {
  serverId: string;
  /** Opens Activity at this job (a job's notification). */
  jobId?: string | null;
  /** Opens the Provision tab at this run (a provisioning run's notification): read only, never continued. */
  provisionId?: string | null;
  /** Opens the Provision tab with this module's fields set (a finding's Fix in {applet.monitor}): nothing is applied. */
  fix?: ProvisionModuleId | null;
  /** `backups`: the environment's Backups and heartbeats page (board OrbBackups), with "← <environment>" back. */
  section?: 'backups' | null;
  /** The environment the page was opened from. */
  from?: { environmentKey: string; name: string } | null;
}

/**
 * A change set another applet planned through the core's server-changes seam (monitor applet design §4.9), for
 * `deploy.changePlan`: its operations, warnings, the hosts the Server reaches and its rung; `prefix` starts every test id.
 */
export interface ChangePlanPayload {
  operations: ServerOperation[];
  warnings: ServerChangeWarning[];
  serverReaches: string[];
  rung: DeployRungInfo;
  prefix: string;
}

export default defineFeature({
  id: 'servers',
  tabTypes: [
    {
      type: 'deploy.server',
      component: () => import('./components/ServerView.vue'),
      icon: Server,
      title: (tab: TabOf<ServerPagePayload>) => tab.title,
    },
    {
      // Review changes' body for another applet's plan, drawn through the registry ({applet.monitor}'s upkeep).
      type: 'deploy.changePlan',
      component: () => import('./components/ChangePlanView.vue'),
      icon: Server,
      title: (tab: TabOf<ChangePlanPayload>) => tab.title,
    },
  ],
  setup(ctx) {
    const stops = [
      attachServers(ctx),
      useServerPageStore().listen(ctx),
      useJobsStore().listen(ctx),
      useProvisionRunsStore().listen(ctx),
      useBackupsStore().listen(ctx),
      useHeartbeatsStore().listen(ctx),
    ];
    return () => {
      for (const stop of stops.reverse()) stop();
    };
  },
});
