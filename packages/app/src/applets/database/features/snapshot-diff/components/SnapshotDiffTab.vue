<script setup lang="ts">
import { toSuiteError, type RowsDiff, type SuiteError } from '@suite/contracts';
import { CommonAlert, CommonAlertDescription, CommonBadge, CommonSpinner } from '@suite/ui-kit';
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
// value is text in the page (DiffCell), never HTML: the rows are the database's.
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
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-4 overflow-auto p-3" data-testid="snapshotDiff.tab">
    <header class="flex flex-wrap items-center gap-2">
      <h2 class="text-sm font-semibold">{{ t('snapshotDiff.tab.title') }}</h2>
      <span v-if="diff" class="text-muted-foreground text-sm" data-testid="snapshotDiff.summary">
        {{ t('snapshotDiff.summary', { count: tables.length }, tables.length) }}
      </span>
    </header>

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
      <CommonAlert v-if="diff.omittedTables > 0" data-testid="snapshotDiff.omittedTables">
        <CommonAlertDescription>
          {{ t('snapshotDiff.omittedTables', { count: diff.omittedTables }, diff.omittedTables) }}
        </CommonAlertDescription>
      </CommonAlert>
      <EmptyState v-if="tables.length === 0" :title="t('snapshotDiff.empty')" />
      <ul class="text-muted-foreground grid list-disc gap-0.5 pl-4 text-xs" data-testid="snapshotDiff.notes">
        <li>{{ t('snapshotDiff.notes.dropped') }}</li>
        <li>{{ t('snapshotDiff.notes.keyless') }}</li>
        <li>{{ t('snapshotDiff.notes.secrets') }}</li>
      </ul>
      <section
        v-for="table in tables"
        :key="table.name"
        class="flex flex-col gap-2"
        data-testid="snapshotDiff.table"
        :data-table="table.name"
      >
        <div class="flex flex-wrap items-center gap-2">
          <h3 class="font-mono text-sm font-semibold">{{ table.name }}</h3>
          <template v-if="!table.keyless">
            <CommonBadge v-if="table.counts.inserted > 0" variant="secondary">
              {{ t('snapshotDiff.counts.inserted', { count: table.counts.inserted }) }}
            </CommonBadge>
            <CommonBadge v-if="table.counts.updated > 0" variant="secondary">
              {{ t('snapshotDiff.counts.updated', { count: table.counts.updated }) }}
            </CommonBadge>
            <CommonBadge v-if="table.counts.deleted > 0" variant="secondary">
              {{ t('snapshotDiff.counts.deleted', { count: table.counts.deleted }) }}
            </CommonBadge>
          </template>
        </div>
        <p v-if="table.keyless" class="text-muted-foreground text-sm" data-testid="snapshotDiff.keyless">
          {{ t('snapshotDiff.keyless', { count: table.counts.omitted }, table.counts.omitted) }}
        </p>
        <template v-else>
          <RowsGrid
            v-if="table.counts.inserted > 0"
            :title="t('snapshotDiff.inserted')"
            testid="snapshotDiff.inserted"
            :grid="table.inserted"
          />
          <UpdatesGrid v-if="table.updated.length > 0" :lines="table.updated" />
          <RowsGrid
            v-if="table.counts.deleted > 0"
            :title="t('snapshotDiff.deleted')"
            testid="snapshotDiff.deleted"
            :grid="table.deleted"
          />
          <p
            v-if="table.counts.omitted > 0"
            class="text-muted-foreground text-xs"
            data-testid="snapshotDiff.omittedRows"
          >
            {{ t('snapshotDiff.omittedRows', { count: table.counts.omitted }, table.counts.omitted) }}
          </p>
        </template>
      </section>
    </template>
  </div>
</template>
