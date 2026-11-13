<script setup lang="ts">
import type { Site, Snapshot } from '@suite/contracts';
import {
  Camera,
  ClipboardCheck,
  Database,
  Layers,
  RotateCcw,
  Sparkles,
  Square,
  Trash2,
  UserRound,
  type LucideIcon,
} from '@lucide/vue';
import {
  CommonButton,
  CommonChip,
  CommonIconTile,
  CommonListCard,
  CommonListRow,
  CommonStatTile,
  type CommonStatusTone,
} from '@suite/ui-kit';
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { megabytes } from '../composables/runtimes';
import { isActive } from '../composables/view';
import { branchTarget, useSiteSnapshotsStore } from '../stores/snapshots';
import SnapshotPlanDialog from './SnapshotPlanDialog.vue';

// A branch site's Snapshots tab (capture and snapshot design §10.1, §16.5 item 3, WP 13.19d; UI design pass v2, board
// OutSnapshots): how many and their size on disk as stat tiles, then the snapshots of its own database as a list card,
// newest first, each with its origin's tile and chips, the seeded one Reset to clean state restores among them. Restore and Remove show the core's
// plan first (SnapshotPlanDialog). A restore replaces the database the site uses, so it waits until the site is
// stopped; a copy an interrupted snapshot left can only be removed.
const props = defineProps<{ site: Site }>();
const { t, locale } = useI18n();
const store = useSiteSnapshotsStore();
const target = computed(() => branchTarget(props.site));
const running = computed(() => isActive(props.site.runtime.state));
watch(
  () => [props.site.id, target.value?.connectionId, target.value?.database] as const,
  () => void store.load(props.site),
  { immediate: true },
);

const nameOf = (snapshot: Snapshot): string =>
  snapshot.label ?? t(`sites.snapshots.origin.${snapshot.origin}`);
const whenOf = (snapshot: Snapshot): string =>
  new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(snapshot.createdAt),
  );
// Why Restore and Remove are off (UI clarity, pass 2), the first reason that holds: their tooltip says so. Restore is
// off exactly when it has a reason, which keyboards and screen readers reach too (CommonButton's disabledReason).
const busyWhy = computed(() => (store.busy ? t('sites.why.busy') : undefined));
const restoreWhy = (snapshot: Snapshot): string | undefined => {
  if (running.value) return t('sites.snapshots.stopFirst');
  if (store.busy) return busyWhy.value;
  return snapshot.bytes === null ? t('sites.snapshots.why.interrupted') : undefined;
};
/** Each origin's tile (UI design pass v2, board OutSnapshots). */
const ORIGINS: Readonly<Record<Snapshot['origin'], { icon: LucideIcon; tone: CommonStatusTone }>> = {
  user: { icon: UserRound, tone: 'neutral' },
  step: { icon: ClipboardCheck, tone: 'info' },
  beforeMigrate: { icon: Database, tone: 'warning' },
  seeded: { icon: Sparkles, tone: 'success' },
};
/** What the snapshots take on disk, together. */
const onDisk = computed(() =>
  megabytes(
    store.snapshots.reduce((sum, snapshot) => sum + (snapshot.bytes ?? 0), 0),
    locale.value,
  ),
);
const id = (snapshot: Snapshot, part?: string): string =>
  `sites.snapshots.${snapshot.id}${part === undefined ? '' : `.${part}`}`;
</script>

<template>
  <section class="grid content-start gap-4 p-4" data-testid="sites.snapshots">
    <p class="text-text-2 text-xs">{{ t('sites.snapshots.description') }}</p>
    <p v-if="target === null" class="text-text-2 text-sm" data-testid="sites.snapshots.noDatabase">
      {{ t('sites.snapshots.noDatabase') }}
    </p>
    <p
      v-else-if="store.loaded && store.snapshots.length === 0"
      class="text-text-2 text-sm"
      data-testid="sites.snapshots.empty"
    >
      {{ t('sites.snapshots.empty', { database: target.database }) }}
    </p>
    <template v-else>
      <div class="grid grid-cols-2 gap-3">
        <CommonStatTile :value="store.snapshots.length" :label="t('sites.snapshots.count')" applet="sites">
          <template #icon><Camera aria-hidden="true" /></template>
        </CommonStatTile>
        <CommonStatTile :value="onDisk" :label="t('sites.snapshots.onDisk')" tone="neutral">
          <template #icon><Layers aria-hidden="true" /></template>
        </CommonStatTile>
      </div>
      <CommonListCard
        :title="t('sites.snapshots.list', { database: target.database })"
        :count="store.snapshots.length"
      >
        <ul :aria-label="t('sites.snapshots.list', { database: target.database })">
          <li v-for="snapshot in store.snapshots" :key="snapshot.id" :data-testid="id(snapshot)">
            <CommonListRow :title="nameOf(snapshot)">
              <template #lead>
                <CommonIconTile :size="32" :tone="ORIGINS[snapshot.origin].tone"
                  ><component :is="ORIGINS[snapshot.origin].icon" aria-hidden="true"
                /></CommonIconTile>
              </template>
              <template #meta>
                <CommonChip>{{ t(`sites.snapshots.origin.${snapshot.origin}`) }}</CommonChip>
                <CommonChip v-if="snapshot.bytes !== null">{{
                  megabytes(snapshot.bytes, locale)
                }}</CommonChip>
                <span class="text-text-3 text-xs">{{ whenOf(snapshot) }}</span>
              </template>
              <template #trailing>
                <CommonButton
                  size="sm"
                  variant="outline"
                  :disabled-reason="restoreWhy(snapshot)"
                  :aria-label="t('sites.snapshots.restoreNamed', { name: nameOf(snapshot) })"
                  :data-testid="id(snapshot, 'restore')"
                  @click="store.ask(snapshot, 'restore')"
                >
                  <RotateCcw class="size-3.5" aria-hidden="true" />
                  {{ t('sites.snapshots.restore') }}
                </CommonButton>
                <CommonButton
                  size="icon-sm"
                  variant="ghost"
                  :disabled-reason="busyWhy"
                  :aria-label="t('sites.snapshots.removeNamed', { name: nameOf(snapshot) })"
                  :title="t('sites.snapshots.removeNamed', { name: nameOf(snapshot) })"
                  :data-testid="id(snapshot, 'remove')"
                  @click="store.ask(snapshot, 'remove')"
                >
                  <Trash2 class="size-3.5" aria-hidden="true" />
                </CommonButton>
              </template>
            </CommonListRow>
          </li>
        </ul>
      </CommonListCard>
      <p
        v-if="running"
        class="bg-warning-soft text-warning inline-flex items-center gap-2 justify-self-start rounded-[10px] px-3 py-2 text-xs font-medium"
        data-testid="sites.snapshots.stopFirst"
      >
        <Square class="size-3.5 shrink-0" aria-hidden="true" />
        {{ t('sites.snapshots.stopFirst') }}
      </p>
    </template>
    <SnapshotPlanDialog />
  </section>
</template>
