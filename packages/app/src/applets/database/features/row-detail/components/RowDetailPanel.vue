<script setup lang="ts">
import { CommonBadge } from '@suite/ui-kit';
import { computed, nextTick, onMounted, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import { useShell } from '#app/shell/use-shell';
import { focusRequested } from '../focus';
import BulkHeader from './BulkHeader.vue';
import ReferencedBySection from './ReferencedBySection.vue';
import RowField from './RowField.vue';

// The right panel `rowDetail` (WP 2.2 item 9, DATA-8): the active row from any grid owner, one field per column, and
// the foreign keys that point at it (database 1.x §3.1, DATA-13). With `bulk` (§4.1, DATA-14) the fields edit every
// selected row together. `rowDetail.show` focuses the first editable field.
const shell = useShell();
const { t } = useI18n();
const row = computed(() => shell.services.get('activeRow').get());

const fields = useTemplateRef<HTMLElement>('fields');
const EDITABLE =
  'textarea:not([readonly]), input:not([readonly]):not([type="checkbox"]), select:not(:disabled), ' +
  'button[role="switch"]:not(:disabled)';

async function focusFirstField(): Promise<void> {
  if (!focusRequested.value) return;
  // The fields render a tick or two after the panel (or a new row) does.
  for (let attempt = 0; attempt < 5; attempt++) {
    await nextTick();
    const target = fields.value?.querySelector<HTMLElement>(EDITABLE);
    if (target) {
      focusRequested.value = false;
      target.focus();
      return;
    }
  }
  focusRequested.value = false;
}
onMounted(() => void focusFirstField());
watch(focusRequested, () => void focusFirstField());
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="rowDetail.panel">
    <template v-if="row">
      <BulkHeader v-if="row.bulk" :bulk="row.bulk" />
      <div v-else class="flex items-center gap-2 border-line border-b px-3 py-2 text-xs">
        <span class="font-medium" data-testid="rowDetail.row">
          {{ t('rowDetail.panel.row', { row: new Intl.NumberFormat().format(row.rowIndex + 1) }) }}
        </span>
        <CommonBadge v-if="!row.editable" variant="outline" data-testid="rowDetail.readOnly">
          {{ t('rowDetail.panel.readOnly') }}
        </CommonBadge>
      </div>
      <div ref="fields" class="min-h-0 flex-1 overflow-auto" data-testid="rowDetail.fields">
        <RowField
          v-for="(column, index) in row.columns"
          :key="`${row.tabId}:${row.rowIndex}:${column.key}`"
          :row="row"
          :column="column"
          :index="index"
        />
        <ReferencedBySection :row="row" />
      </div>
    </template>
    <EmptyState v-else :title="t('rowDetail.panel.empty')" data-testid="rowDetail.empty" />
  </div>
</template>
