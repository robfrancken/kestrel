<script setup lang="ts">
import { toSuiteError, type RowsDiff, type SuiteError } from '@suite/contracts';
import {
  CommonBadge,
  CommonCard,
  CommonIconTile,
  CommonNotice,
  CommonPageHeader,
  CommonSpinner,
  CommonStatTile,
} from '@suite/ui-kit';
import { ArrowLeftRight, Lock, Minus, Pencil, Plus, Table2 } from '@lucide/vue';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useCore } from '#app/shell/use-shell';
import { tableView } from '../composables/model';
import type { SnapshotDiffPayload } from '../types';
import RowsGrid from './RowsGrid.vue';
import UpdatesGrid from './UpdatesGrid.vue';

// The step diff tab (capture and snapshot design §14): each changed table with its inserted, updated and deleted
// rows by key, a keyless table's count, and what the diff's limits left out. Read-only, with nothing to run; every
// value is text in the page (DiffCell), never HTML: the rows are the database's. UI-27 (board NebSnapshot): a page
// header with a read-only badge, stat tiles (tables changed, inserted, updated, deleted), and a card per table with its
// counts as badges, its updates as before → after lines and its inserted and deleted rows as tinted lines.
const props = defineProps<{ tab: { id: string; payload: SnapshotDiffPayload } }>();
const { t } = useI18n();
const core = useCore();

const diff = shallowRef<RowsDiff | null>(null);
const error = shallowRef<SuiteError | null>(null);
const loading = shallowRef(true);

watch(
  () => props.tab.payload.diffId,
  async (diffId) => {
    loading.value = true;
    error.value = null;
    try {
      diff.value = await core.snapshots.diff.get({ diffId });
    } catch (failure) {
      diff.value = null;
      error.value = toSuiteError(failure);
    } finally {
      loading.value = false;
    }
  },
  { immediate: true },
);

const tables = computed(() => diff.value?.tables.map(tableView) ?? []);
const total = (kind: 'inserted' | 'updated' | 'deleted'): number =>
  tables.value.reduce((sum, table) => sum + table.counts[kind], 0);
const STATS = [
  { id: 'inserted', tone: 'success', icon: Plus },
  { id: 'updated', tone: 'info', icon: Pencil },
  { id: 'deleted', tone: 'danger', icon: Minus },
] as const;
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-4 overflow-auto px-8 pt-7 pb-8" data-testid="snapshotDiff.tab">
    <CommonPageHeader :menu-label="t('snapshotDiff.tab.title')">
      <template #lead>
        <CommonIconTile :size="44" applet="database"><ArrowLeftRight aria-hidden="true" /></CommonIconTile>
      </template>
      <template #title>{{ t('snapshotDiff.tab.title') }}</template>
      <template #status>
        <div class="flex flex-wrap items-center gap-2">
          <CommonBadge tone="neutral">{{ t('snapshotDiff.readOnly') }}</CommonBadge>
          <span v-if="diff" class="sr-only" data-testid="snapshotDiff.summary">{{
            t('snapshotDiff.summary', { count: tables.length }, tables.length)
          }}</span>
        </div>
      </template>
    </CommonPageHeader>

    <div
      v-if="loading"
      class="text-muted-foreground flex items-center gap-2 text-sm"
      data-testid="snapshotDiff.loading"
    >
      <CommonSpinner class="size-4" />
      {{ t('snapshotDiff.loading') }}
    </div>
    <ErrorBlock v-else-if="error" :error="error" :title="t('snapshotDiff.failed')" />
    <template v-else-if="diff">
      <CommonNotice v-if="diff.omittedTables > 0" tone="needsYou" data-testid="snapshotDiff.omittedTables">
        {{ t('snapshotDiff.omittedTables', { count: diff.omittedTables }, diff.omittedTables) }}
      </CommonNotice>
      <div class="grid grid-cols-2 gap-3 md:grid-cols-4">
        <CommonStatTile
          :value="tables.length"
          :label="t('snapshotDiff.stat.tables')"
          applet="database"
          data-testid="snapshotDiff.stat.tables"
        >
          <template #icon><Table2 aria-hidden="true" /></template>
        </CommonStatTile>
        <CommonStatTile
          v-for="stat in STATS"
          :key="stat.id"
          :value="total(stat.id)"
          :label="t(`snapshotDiff.stat.${stat.id}`)"
          :tone="stat.tone"
          :data-testid="`snapshotDiff.stat.${stat.id}`"
        >
          <template #icon><component :is="stat.icon" aria-hidden="true" /></template>
        </CommonStatTile>
      </div>
      <EmptyState v-if="tables.length === 0" :title="t('snapshotDiff.empty')" />
      <CommonCard
        v-for="table in tables"
        :key="table.name"
        class="gap-3 px-4 py-4"
        data-testid="snapshotDiff.table"
        :data-table="table.name"
      >
        <div class="flex flex-wrap items-center gap-3">
          <CommonIconTile :size="32" applet="database"><Table2 aria-hidden="true" /></CommonIconTile>
          <h3 class="m-0 flex-1 truncate font-mono text-sm font-semibold" translate="no">{{ table.name }}</h3>
          <template v-if="!table.keyless">
            <CommonBadge v-if="table.counts.inserted > 0" tone="success">
              {{ t('snapshotDiff.counts.inserted', { count: table.counts.inserted }) }}
            </CommonBadge>
            <CommonBadge v-if="table.counts.updated > 0" tone="info">
              {{ t('snapshotDiff.counts.updated', { count: table.counts.updated }) }}
            </CommonBadge>
            <CommonBadge v-if="table.counts.deleted > 0" tone="danger">
              {{ t('snapshotDiff.counts.deleted', { count: table.counts.deleted }) }}
            </CommonBadge>
          </template>
        </div>
        <p v-if="table.keyless" class="text-text-2 m-0 text-sm" data-testid="snapshotDiff.keyless">
          {{ t('snapshotDiff.keyless', { count: table.counts.omitted }, table.counts.omitted) }}
        </p>
        <template v-else>
          <UpdatesGrid v-if="table.updated.length > 0" :lines="table.updated" />
          <RowsGrid
            v-if="table.counts.inserted > 0"
            :title="t('snapshotDiff.inserted')"
            testid="snapshotDiff.inserted"
            kind="inserted"
            :grid="table.inserted"
          />
          <RowsGrid
            v-if="table.counts.deleted > 0"
            :title="t('snapshotDiff.deleted')"
            testid="snapshotDiff.deleted"
            kind="deleted"
            :grid="table.deleted"
          />
          <p
            v-if="table.counts.omitted > 0"
            class="text-text-3 m-0 text-xs"
            data-testid="snapshotDiff.omittedRows"
          >
            {{ t('snapshotDiff.omittedRows', { count: table.counts.omitted }, table.counts.omitted) }}
          </p>
        </template>
      </CommonCard>
      <ul
        class="text-text-2 m-0 flex list-none flex-col gap-1.5 p-0 text-xs"
        data-testid="snapshotDiff.notes"
      >
        <li
          v-for="note in ['dropped', 'keyless', 'secrets']"
          :key="note"
          class="bg-neutral-soft flex items-center gap-2 self-start rounded-[10px] px-3 py-2"
        >
          <Lock v-if="note === 'secrets'" class="size-3.5 shrink-0" aria-hidden="true" />{{
            t(`snapshotDiff.notes.${note}`)
          }}
        </li>
      </ul>
    </template>
  </div>
</template>
