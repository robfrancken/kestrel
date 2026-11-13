<script setup lang="ts">
import { ArrowLeft } from '@lucide/vue';
import { CommonBadge, CommonButton, CommonCard, CommonPageHeader } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatDateTime } from '#app/shared/dates';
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
// opened from its ··· menu: "← <environment>", the title with the environment and the Server as chips, Back up now
// (Run now on its first backup, through Review changes like every change), the last backup in figures, then the
// Server's backups and heartbeats as their sections show them. The figures are the listing's: no dump is read.
const props = defineProps<{ from: { environmentKey: string; name: string } | null }>();
const { t } = useI18n();
const page = useServerPageStore();
const store = useBackupsStore();
const changes = useChangesStore();
const changesOff = useChangesOff();

const first = computed(() => store.backups?.[0] ?? null);
const stats = computed(() => {
  const backup = first.value;
  if (backup === null) return [];
  const newest = backup.dumps[0] ?? null;
  const size = newest === null ? null : bytesOf(newest.bytes);
  return [
    {
      id: 'last',
      value: backup.lastRun ? formatDateTime(backup.lastRun.at) : t('deploy.server.backupsPage.never'),
      label: t(
        backup.lastRun === null || backup.lastRun.ok
          ? 'deploy.server.backupsPage.last'
          : 'deploy.server.backupsPage.lastFailed',
      ),
    },
    {
      id: 'size',
      value: size === null ? '—' : unitText(size.value, size.unit),
      label: t('deploy.server.backupsPage.size'),
    },
    {
      id: 'kept',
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
    <div class="mx-auto grid w-full max-w-[880px] gap-6 px-6 pt-8 pb-12 sm:px-10">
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
        <template #status>
          <div class="flex flex-wrap items-center gap-2">
            <CommonBadge v-if="from" variant="secondary" class="font-normal" translate="no">{{
              from.name
            }}</CommonBadge>
            <CommonBadge variant="secondary" class="font-normal">{{ page.server?.name ?? '' }}</CommonBadge>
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
        <CommonCard
          v-for="stat in stats"
          :key="stat.id"
          class="gap-1 px-4 py-3.5"
          :data-testid="`deploy.server.backupsPage.stat.${stat.id}`"
        >
          <span class="text-text text-xl font-semibold tabular-nums">{{ stat.value }}</span>
          <span class="text-text-3 text-xs">{{ stat.label }}</span>
        </CommonCard>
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
