<script setup lang="ts">
import { CommonSeparator, CommonTooltipProvider } from '@suite/ui-kit';
import { Copy, Filter, Plus, RefreshCw, Trash2 } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import type { TableTabController } from '../stores/table-tabs';
import ColumnsMenu from './ColumnsMenu.vue';
import ToolbarButton from './ToolbarButton.vue';

// The table toolbar (WP 2.2 item 1): refresh, filters, columns, add, duplicate and delete, under the page header
// (UI-4b), which holds the changes, Review and the ··· menu.
const props = defineProps<{
  controller: TableTabController;
  /** Why rows can't be edited, shown on the disabled edit buttons. */
  editDisabledReason: string | null;
  /** False on an engine without row edits (WP 5.5): Add row, Duplicate and Delete aren't offered at all. */
  rowEdits: boolean;
  hasSelection: boolean;
}>();
const emit = defineEmits<{
  refresh: [];
  toggleFilters: [];
  addRow: [];
  duplicate: [];
  delete: [];
}>();
const { t } = useI18n();
// UI clarity: why Duplicate and Delete are disabled, or null when they aren't.
const selectionBlocked = computed(
  () => props.editDisabledReason ?? (props.hasSelection ? null : t('tableBrowser.toolbar.selectFirst')),
);
</script>

<template>
  <CommonTooltipProvider :delay-duration="400">
    <div
      class="flex min-h-11 flex-wrap items-center gap-2 px-5 py-1"
      role="toolbar"
      :aria-label="t('tableBrowser.toolbar.label')"
      data-testid="tableBrowser.toolbar"
    >
      <ToolbarButton
        :label="t('tableBrowser.toolbar.refresh')"
        :icon="RefreshCw"
        command-id="tableBrowser.refresh"
        data-testid="tableBrowser.toolbar.refresh"
        @click="emit('refresh')"
      />
      <ToolbarButton
        :label="t('tableBrowser.toolbar.filters')"
        :icon="Filter"
        command-id="tableBrowser.toggleFilters"
        :pressed="controller.payload.value.filtersOpen"
        data-testid="tableBrowser.toolbar.filters"
        @click="emit('toggleFilters')"
      />
      <ColumnsMenu :controller="controller" />
      <template v-if="rowEdits">
        <CommonSeparator orientation="vertical" class="h-5" />
        <ToolbarButton
          :label="t('tableBrowser.toolbar.addRow')"
          :icon="Plus"
          command-id="tableBrowser.addRow"
          :disabled="editDisabledReason !== null"
          :disabled-reason="editDisabledReason"
          data-testid="tableBrowser.toolbar.addRow"
          @click="emit('addRow')"
        />
        <ToolbarButton
          :label="t('tableBrowser.toolbar.duplicate')"
          :icon="Copy"
          :disabled="selectionBlocked !== null"
          :disabled-reason="selectionBlocked"
          data-testid="tableBrowser.toolbar.duplicate"
          @click="emit('duplicate')"
        />
        <ToolbarButton
          :label="t('tableBrowser.toolbar.delete')"
          :icon="Trash2"
          :disabled="selectionBlocked !== null"
          :disabled-reason="selectionBlocked"
          data-testid="tableBrowser.toolbar.delete"
          @click="emit('delete')"
        />
      </template>
    </div>
  </CommonTooltipProvider>
</template>
