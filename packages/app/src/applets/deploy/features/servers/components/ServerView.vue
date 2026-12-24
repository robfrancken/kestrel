<script setup lang="ts">
import { Check, RotateCw, Server as ServerIcon } from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonChip,
  CommonDropdownMenuItem,
  CommonIconTile,
  CommonPageHeader,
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
import { useChangesOff } from '../composables/changes-off';
import { useAuditStore } from '../stores/audit';
import { useBackupsStore } from '../stores/backups';
import { useChangesStore } from '../stores/changes';
import { useHeartbeatsStore } from '../stores/heartbeats';
import { useJobsStore } from '../stores/jobs';
import { useProvisionStore } from '../stores/provision';
import { SERVER_TABS, useServerPageStore, type ServerTab } from '../stores/page';
import { useProvisionRunsStore } from '../stores/runs';
import { servers } from '../composables/context';
import ActivityTab from './ActivityTab.vue';
import AuditTab from './AuditTab.vue';
import BackupsPage from './BackupsPage.vue';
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

// The Server page (tab type `deploy.server`; design §4.1, plan PR 14; UI design pass v2, board OrbServer): the header
// has the server tile, the Server's name, whether it answered as a badge, its login and system as chips, and Run checks (the probe and
// the managed state again) as the main action, with Edit in Settings in its ··· menu. Then Overview, Provision (deploy
// Phase 3), Sites, PHP, Services, Workers, Cron, Firewall, Backups, Heartbeats and Audit (deploy Phase 4), and
// Activity. The deploys workbench mounts it once per Server; a payload with a job opens Activity at that job, and one
// with a provisioning run opens the Provision tab at that run, which it only reads. A payload with `section: 'backups'`
// is an environment's Backups and heartbeats page instead (board OrbBackups).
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
const backupsPage = computed(() => props.tab.payload.section === 'backups');
/** Whether the Server answered its last read, in words and a tone. */
const reach = computed(() => {
  if (page.probeError) return { tone: 'danger' as const, text: t('deploy.server.reach.failed') };
  if (page.probe) return { tone: 'success' as const, text: t('deploy.server.reach.ok') };
  return { tone: 'neutral' as const, text: t('deploy.server.reach.reading') };
});
const canEdit = servers().commands.exists('settings.open');
const editInSettings = (): void =>
  void servers()
    .commands.execute('settings.open', { section: 'servers' })
    .catch(() => undefined);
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
const changesOff = useChangesOff();

function refresh(): void {
  void page.refreshProbe();
  void page.refreshState();
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col" data-testid="deploy.server">
    <EmptyState v-if="page.missing" :title="t('deploy.server.missing')" data-testid="deploy.server.missing" />
    <BackupsPage v-else-if="backupsPage" :from="tab.payload.from ?? null" />
    <template v-else>
      <div class="shrink-0 px-6 pt-8 pb-2 sm:px-10">
        <CommonPageHeader
          :title="server?.name ?? ''"
          :menu-label="t('deploy.server.menu', { server: server?.name ?? '' })"
          data-testid="deploy.server.header"
        >
          <template #title>
            <span data-testid="deploy.server.name">{{ server?.name ?? '' }}</span>
          </template>
          <template #lead>
            <CommonIconTile :size="44"><ServerIcon aria-hidden="true" /></CommonIconTile>
          </template>
          <template #status>
            <div class="mt-0.5 flex flex-wrap items-center gap-1.5">
              <CommonBadge :tone="reach.tone" data-testid="deploy.server.reach">{{ reach.text }}</CommonBadge>
              <CommonChip mono data-testid="deploy.server.address">{{ address }}</CommonChip>
              <CommonChip v-if="page.probe?.os">{{ page.probe.os.pretty }}</CommonChip>
              <EnvironmentBadge v-if="server" :environment="server.environment" :color="server.color" />
              <span v-if="page.probe" class="text-text-3 text-xs" data-testid="deploy.server.probedAt">{{
                t('deploy.server.probedAt', { time: formatDateTime(page.probe.probedAt) })
              }}</span>
            </div>
            <p
              v-if="probeOff"
              class="text-text-3 mt-1 text-xs"
              data-testid="deploy.server.probe.disabledReason"
            >
              {{ probeOff }}
            </p>
          </template>
          <template #actions>
            <CommonButton
              :disabled-reason="probeOff"
              data-testid="deploy.server.probe.refresh"
              @click="refresh"
            >
              <RotateCw
                v-if="page.probing"
                class="size-3.5 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              <Check v-else class="size-3.5" aria-hidden="true" />
              {{ t('deploy.server.refresh') }}
            </CommonButton>
          </template>
          <template #menu>
            <CommonDropdownMenuItem
              v-if="canEdit"
              data-testid="deploy.server.edit"
              @select="editInSettings"
              >{{ t('deploy.server.edit') }}</CommonDropdownMenuItem
            >
          </template>
        </CommonPageHeader>
      </div>
      <p
        v-if="changesOff"
        class="text-text-3 shrink-0 px-6 py-1.5 text-xs sm:px-10"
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
        <!-- Twelve tabs don't fit a short window's panel: they wrap inside it instead of running past its edge. Wrapped,
             each tab keeps its own height and width (the dev run of 2026-11-18): the kit's tab is a share of the list's
             height and grows to fill its row, so a second row ran under the panel, which took its clicks. -->
        <CommonTabsList
          class="mx-6 mt-2 max-w-[calc(100%-3rem)] flex-wrap justify-start self-start sm:mx-10 sm:max-w-[calc(100%-5rem)]"
          data-testid="deploy.server.tabs"
        >
          <CommonTabsTrigger
            v-for="name in SERVER_TABS"
            :key="name"
            :value="name"
            class="h-auto flex-none"
            :data-testid="`deploy.server.tabs.${name}`"
            >{{ t(`deploy.server.tabs.${name}`) }}</CommonTabsTrigger
          >
        </CommonTabsList>
        <CommonTabsContent
          v-for="name in SERVER_TABS"
          :key="name"
          :value="name"
          class="flex min-h-0 flex-1 flex-col overflow-auto sm:px-6"
        >
          <component :is="SECTIONS[name]" />
        </CommonTabsContent>
      </CommonTabs>
    </template>
    <ChangeSetSheet />
  </div>
</template>
