<script setup lang="ts">
import { CommonBadge } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '../../../../../shared/components/EmptyState.vue';
import { useShell } from '../../../../../shell/use-shell';
import ReferencedBySection from './ReferencedBySection.vue';
import RowField from './RowField.vue';

// The right panel `rowDetail` (WP 2.2 item 9, DATA-8): the active row from any grid owner, one field per column, and
// the foreign keys that point at it (database 1.x §3.1, DATA-13).
const shell = useShell();
const { t } = useI18n();
const row = computed(() => shell.services.get('activeRow').get());
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="rowDetail.panel">
    <template v-if="row">
      <div class="flex items-center gap-2 border-b px-3 py-2 text-xs">
        <span class="font-medium" data-testid="rowDetail.row">
          {{ t('rowDetail.panel.row', { row: new Intl.NumberFormat().format(row.rowIndex + 1) }) }}
        </span>
        <CommonBadge v-if="!row.editable" variant="outline" data-testid="rowDetail.readOnly">
          {{ t('rowDetail.panel.readOnly') }}
        </CommonBadge>
      </div>
      <div class="min-h-0 flex-1 overflow-auto" data-testid="rowDetail.fields">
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
