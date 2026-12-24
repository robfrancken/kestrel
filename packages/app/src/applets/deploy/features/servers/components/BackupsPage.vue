<script setup lang="ts">
import { Archive, ArrowLeft, CalendarClock, DatabaseBackup, HardDrive } from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonChip,
  CommonIconTile,
  CommonPageHeader,
  CommonStatTile,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatDateTime } from '#app/shared/dates';
import { homeAge, useNow } from '#app/shell/components/home/age';
import { useChangesOff } from '../composables/changes-off';
import { servers } from '../composables/context';
import { bytesOf } from '../composables/backups';
import { unitText } from '../composables/view';
import { useBackupsStore } from '../stores/backups';
import { useChangesStore } from '../stores/changes';
import { useServerPageStore } from '../stores/page';
import BackupsTab from './BackupsTab.vue';
import HeartbeatsTab from './HeartbeatsTab.vue';

// An environment's Backups and heartbeats page (deploy Phase 4 plan §3.4, §3.5; UI design pass v2, board OrbBackups),
// opened from its ··· menu: "← <environment>", the backups tile, the title with the environment and the Server, Back
// up now (Run now on its first backup, through Review changes like every change), the last backup as stat tiles, then
// the Server's backups and heartbeats as their sections show them. The figures are the listing's: no dump is read.
const props = defineProps<{ from: { environmentKey: string; name: string } | null }>();
const { t } = useI18n();
const page = useServerPageStore();
const store = useBackupsStore();
const changes = useChangesStore();
const changesOff = useChangesOff();
const now = useNow();

const first = computed(() => store.backups?.[0] ?? null);
const stats = computed(() => {
  const backup = first.value;
  if (backup === null) return [];
  const newest = backup.dumps[0] ?? null;
  const size = newest === null ? null : bytesOf(newest.bytes);
  return [
    {
      id: 'last',
      icon: CalendarClock,
      tone: backup.lastRun === null || backup.lastRun.ok ? ('success' as const) : ('danger' as const),
      // The short form Home uses ("3h", "Yesterday", "Dec 2"), so it fits the tile on one line; the full date and
      // time are its title (UI polish 2026-12-24).
      value: backup.lastRun
        ? homeAge(backup.lastRun.at, now.value, 'short', {
            now: t('shell.home.age.now'),
            yesterday: t('shell.home.age.yesterday'),
          })
        : t('deploy.server.backupsPage.never'),
      title: backup.lastRun ? formatDateTime(backup.lastRun.at) : undefined,
      label: t(
        backup.lastRun === null || backup.lastRun.ok
          ? 'deploy.server.backupsPage.last'
          : 'deploy.server.backupsPage.lastFailed',
      ),
    },
    {
      id: 'size',
      icon: HardDrive,
      tone: 'info' as const,
      value: size === null ? '—' : unitText(size.value, size.unit),
      label: t('deploy.server.backupsPage.size'),
    },
    {
      id: 'kept',
      icon: Archive,
      tone: 'neutral' as const,
      value: t('deploy.server.backupsPage.keptOf', { n: backup.dumps.length, keep: backup.keep }),
      label: t('deploy.server.backupsPage.kept'),
    },
  ];
});

const back = (): void => {
  if (props.from === null) return;
  void servers()
    .commands.execute('deploy.openTarget', { environmentKey: props.from.environmentKey })
    .catch(() => undefined);
};
const backUpNow = (): void => {
  if (first.value !== null)
    void changes.reviewHere({ area: 'backup', action: 'start', slug: first.value.slug });
};
</script>

<template>
  <div class="min-h-0 flex-1 overflow-auto" data-testid="deploy.server.backupsPage">
    <div class="page-panel grid gap-6 pt-8 pb-12">
      <CommonPageHeader
        :title="t('deploy.server.backupsPage.title')"
        :menu-label="t('deploy.server.menu', { server: page.server?.name ?? '' })"
      >
        <template v-if="from" #breadcrumb>
          <CommonButton
            variant="link"
            size="xs"
            class="text-text-2 h-auto gap-1 p-0 text-xs"
            data-testid="deploy.server.backupsPage.back"
            @click="back"
          >
            <ArrowLeft class="size-3.5" aria-hidden="true" />
            <!-- The Project's own name for the environment: data. -->
            <span translate="no">{{ from.name }}</span>
          </CommonButton>
        </template>
        <template #lead>
          <CommonIconTile :size="44"><DatabaseBackup aria-hidden="true" /></CommonIconTile>
        </template>
        <template #status>
          <div class="mt-0.5 flex flex-wrap items-center gap-1.5">
            <CommonBadge v-if="from" tone="neutral" translate="no">{{ from.name }}</CommonBadge>
            <CommonChip>{{ page.server?.name ?? '' }}</CommonChip>
          </div>
        </template>
        <template #actions>
          <CommonButton
            v-if="first"
            :disabled-reason="changesOff"
            data-testid="deploy.server.backupsPage.now"
            @click="backUpNow"
            >{{ t('deploy.server.backupsPage.now') }}</CommonButton
          >
        </template>
      </CommonPageHeader>
      <div v-if="stats.length > 0" class="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <CommonStatTile
          v-for="stat in stats"
          :key="stat.id"
          :value="stat.value"
          :label="stat.label"
          :tone="stat.tone"
          :title="stat.title"
          :data-testid="`deploy.server.backupsPage.stat.${stat.id}`"
        >
          <template #icon><component :is="stat.icon" aria-hidden="true" /></template>
        </CommonStatTile>
      </div>
      <section class="grid gap-2" aria-labelledby="deploy-backups-page-backups">
        <h2 id="deploy-backups-page-backups" class="text-text-3 text-xs font-medium">
          {{ t('deploy.server.backupsPage.backups') }}
        </h2>
        <CommonCard class="gap-0 p-0"><BackupsTab /></CommonCard>
      </section>
      <section class="grid gap-2" aria-labelledby="deploy-backups-page-heartbeats">
        <h2 id="deploy-backups-page-heartbeats" class="text-text-3 text-xs font-medium">
          {{ t('deploy.server.backupsPage.heartbeats') }}
        </h2>
        <CommonCard class="gap-0 p-0"><HeartbeatsTab /></CommonCard>
        <p class="text-text-3 text-xs">{{ t('deploy.server.backupsPage.urlKept') }}</p>
      </section>
    </div>
  </div>
</template>
