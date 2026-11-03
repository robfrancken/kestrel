<script setup lang="ts">
import type { Site, Snapshot } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { megabytes } from '../composables/runtimes';
import { isActive } from '../composables/view';
import { branchTarget, useSiteSnapshotsStore } from '../stores/snapshots';
import SnapshotPlanDialog from './SnapshotPlanDialog.vue';

// A branch site's Snapshots tab (capture and snapshot design §10.1, §16.5 item 3, WP 13.19d): the snapshots of its own
// database, newest first, the seeded one Reset to clean state restores among them. Restore and Remove show the core's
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
const id = (snapshot: Snapshot, part?: string): string =>
  `sites.snapshots.${snapshot.id}${part === undefined ? '' : `.${part}`}`;
</script>

<template>
  <section class="grid content-start gap-3 p-4" data-testid="sites.snapshots">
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
      <ul class="divide-line divide-y" :aria-label="t('sites.snapshots.list', { database: target.database })">
        <li
          v-for="snapshot in store.snapshots"
          :key="snapshot.id"
          class="flex items-center gap-3 py-2"
          :data-testid="id(snapshot)"
        >
          <div class="min-w-0 flex-1">
            <p class="text-text-1 truncate text-sm">{{ nameOf(snapshot) }}</p>
            <p class="text-text-3 text-xs">
              {{ whenOf(snapshot) }}
              <template v-if="snapshot.bytes !== null"
                >{{ t('sites.snapshots.separator') }}{{ megabytes(snapshot.bytes, locale) }}</template
              >
            </p>
          </div>
          <CommonButton
            size="sm"
            variant="outline"
            :disabled-reason="restoreWhy(snapshot)"
            :aria-label="t('sites.snapshots.restoreNamed', { name: nameOf(snapshot) })"
            :data-testid="id(snapshot, 'restore')"
            @click="store.ask(snapshot, 'restore')"
            >{{ t('sites.snapshots.restore') }}</CommonButton
          >
          <CommonButton
            size="sm"
            variant="ghost"
            :disabled="store.busy"
            :title="busyWhy"
            :aria-label="t('sites.snapshots.removeNamed', { name: nameOf(snapshot) })"
            :data-testid="id(snapshot, 'remove')"
            @click="store.ask(snapshot, 'remove')"
            >{{ t('sites.snapshots.remove') }}</CommonButton
          >
        </li>
      </ul>
      <p v-if="running" class="text-text-3 text-xs" data-testid="sites.snapshots.stopFirst">
        {{ t('sites.snapshots.stopFirst') }}
      </p>
    </template>
    <SnapshotPlanDialog />
  </section>
</template>
