<script setup lang="ts">
import { RotateCw } from '@lucide/vue';
import {
  CommonButton,
  CommonTabs,
  CommonTabsContent,
  CommonTabsList,
  CommonTabsTrigger,
} from '@suite/ui-kit';
import { computed, onBeforeUnmount, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { formatDateTime } from '#app/shared/dates';
import type { TabOf } from '#app/shell/types';
import type { ServerPagePayload } from '../feature';
import { useAuditStore } from '../stores/audit';
import { useBackupsStore } from '../stores/backups';
import { useChangesStore } from '../stores/changes';
import { useHeartbeatsStore } from '../stores/heartbeats';
import { useJobsStore } from '../stores/jobs';
import { useProvisionStore } from '../stores/provision';
import { SERVER_TABS, useServerPageStore, type ServerTab } from '../stores/page';
import { useProvisionRunsStore } from '../stores/runs';
import ActivityTab from './ActivityTab.vue';
import AuditTab from './AuditTab.vue';
import BackupsTab from './BackupsTab.vue';
import ChangeSetSheet from './ChangeSetSheet.vue';
import CronTab from './CronTab.vue';
import FirewallTab from './FirewallTab.vue';
import HeartbeatsTab from './HeartbeatsTab.vue';
import OverviewTab from './OverviewTab.vue';
import PhpTab from './PhpTab.vue';
import ProvisionTab from './ProvisionTab.vue';
import ServicesTab from './ServicesTab.vue';
import SitesTab from './SitesTab.vue';
import WorkersTab from './WorkersTab.vue';

// The Server page (tab type `deploy.server`; design §4.1, plan PR 14): the Server's name, environment pill and address,
// Refresh (the probe and the managed state again), then Overview, Provision (deploy Phase 3), Sites, PHP, Services,
// Workers, Cron, Firewall, Backups, Heartbeats and Audit (deploy Phase 4), and Activity. The deploys workbench mounts it once per Server; a payload with a job opens
// Activity at that job, and one with a provisioning run opens the Provision tab at that run, which it only reads.
const props = defineProps<{ tab: TabOf<ServerPagePayload> }>();
const { t } = useI18n();
const page = useServerPageStore();
const jobs = useJobsStore();
const changes = useChangesStore();
const provision = useProvisionStore();
const runs = useProvisionRunsStore();
const audit = useAuditStore();
const backups = useBackupsStore();
const heartbeats = useHeartbeatsStore();

const SECTIONS = {
  overview: OverviewTab,
  provision: ProvisionTab,
  sites: SitesTab,
  php: PhpTab,
  services: ServicesTab,
  workers: WorkersTab,
  cron: CronTab,
  firewall: FirewallTab,
  backups: BackupsTab,
  heartbeats: HeartbeatsTab,
  audit: AuditTab,
  activity: ActivityTab,
} as const satisfies Record<ServerTab, unknown>;

const serverId = computed(() => props.tab.payload.serverId);
void page.show(serverId.value);
void jobs.load(serverId.value);
void runs.load(serverId.value);
// Each hand-off is a new payload, so the same job's or run's link opens it again after Back.
watch(
  () => props.tab.payload,
  (payload) => {
    if (payload.provisionId) {
      page.tab = 'provision';
      void runs.open(payload.provisionId);
    } else if (payload.jobId) {
      page.tab = 'activity';
      void jobs.open(payload.jobId);
    }
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  changes.discard();
  provision.hide();
  audit.hide();
  backups.hide();
  heartbeats.hide();
  runs.reset();
  jobs.reset();
  page.hide();
});

const server = computed(() => page.server);
const address = computed(() =>
  server.value ? `${server.value.user}@${server.value.host}:${server.value.port}` : '',
);

function onTab(value: string | number): void {
  if ((SERVER_TABS as readonly unknown[]).includes(value)) page.tab = value as ServerTab;
}

/** Why the page's buttons wait: a probe for Refresh, and a change being planned or applied for every edit. */
const probeOff = computed(() =>
  page.probing ? t('deploy.server.off.probing', { server: server.value?.name ?? '' }) : null,
);
const changesOff = computed(() =>
  changes.busy ? t('deploy.server.off.changes', { server: server.value?.name ?? '' }) : null,
);

function refresh(): void {
  void page.refreshProbe();
  void page.refreshState();
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col" data-testid="deploy.server">
    <EmptyState v-if="page.missing" :title="t('deploy.server.missing')" data-testid="deploy.server.missing" />
    <template v-else>
      <header class="border-line flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b px-4 py-3">
        <h2 class="text-title font-semibold" data-testid="deploy.server.name">{{ server?.name ?? '' }}</h2>
        <EnvironmentBadge v-if="server" :environment="server.environment" :color="server.color" />
        <span class="text-text-2 font-mono text-xs" data-testid="deploy.server.address">{{ address }}</span>
        <span class="ml-auto flex items-center gap-2">
          <span
            v-if="probeOff"
            class="text-text-3 text-xs"
            data-testid="deploy.server.probe.disabledReason"
            >{{ probeOff }}</span
          >
          <span v-if="page.probe" class="text-text-3 text-xs" data-testid="deploy.server.probedAt">{{
            t('deploy.server.probedAt', { time: formatDateTime(page.probe.probedAt) })
          }}</span>
          <CommonButton
            size="sm"
            variant="outline"
            :disabled="page.probing"
            data-testid="deploy.server.probe.refresh"
            @click="refresh"
          >
            <RotateCw
              class="size-3.5"
              :class="page.probing ? 'animate-spin motion-reduce:animate-none' : ''"
              aria-hidden="true"
            />
            {{ t('deploy.server.refresh') }}
          </CommonButton>
        </span>
      </header>
      <p
        v-if="changesOff"
        class="text-text-3 border-line shrink-0 border-b px-4 py-1.5 text-xs"
        role="status"
        data-testid="deploy.server.changes.disabledReason"
      >
        {{ changesOff }}
      </p>
      <CommonTabs
        :model-value="page.tab"
        class="flex min-h-0 flex-1 flex-col gap-0"
        @update:model-value="onTab"
      >
        <CommonTabsList class="mx-4 mt-2 self-start">
          <CommonTabsTrigger
            v-for="name in SERVER_TABS"
            :key="name"
            :value="name"
            :data-testid="`deploy.server.tabs.${name}`"
            >{{ t(`deploy.server.tabs.${name}`) }}</CommonTabsTrigger
          >
        </CommonTabsList>
        <CommonTabsContent
          v-for="name in SERVER_TABS"
          :key="name"
          :value="name"
          class="flex min-h-0 flex-1 flex-col overflow-auto"
        >
          <component :is="SECTIONS[name]" />
        </CommonTabsContent>
      </CommonTabs>
    </template>
    <ChangeSetSheet />
  </div>
</template>
