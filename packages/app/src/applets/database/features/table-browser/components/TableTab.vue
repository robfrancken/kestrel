<script setup lang="ts">
import { DataGrid } from '@suite/grid';
import type { SortSpec } from '@suite/contracts';
import { CommonSpinner } from '@suite/ui-kit';
import { computed, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '../../../../../shared/components/ErrorBlock.vue';
import type { TabOf } from '../../../../../shell/types';
import { useShell } from '../../../../../shell/use-shell';
import { useTableBrowserStore } from '../stores/table-tabs';
import type { TablePayload } from '../types';
import TablePager from './TablePager.vue';
import FilterBar from './filters/FilterBar.vue';
import StatusLine from './StatusLine.vue';
import TableToolbar from './TableToolbar.vue';

// The `table` tab (WP 2.2): toolbar, the grid over the current page, the status line and the pager. Its state is
// the tab's controller (stores/table-tabs.ts), which outlives this component when another tab is shown.
const props = defineProps<{ tab: TabOf<TablePayload> }>();
const shell = useShell();
const { t } = useI18n();
const controller = useTableBrowserStore().ensure(props.tab.id, props.tab.payload);

const source = computed(() => controller.source.value);
const sort = computed<SortSpec[]>(() => controller.payload.value.sort);

function onFocusIn(event: FocusEvent): void {
  // The tab content would mark every focus 'other': the grid is ours to report (spec 02 §9.2).
  event.stopPropagation();
  const inGrid = (event.target as HTMLElement | null)?.closest('[data-testid="tableBrowser.grid"]') !== null;
  shell.context.set('focus', inGrid ? 'grid' : 'other');
}

onMounted(() => {
  shell.context.set('grid.editable', controller.notEditable.value === null);
});
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="tableBrowser.tab" @focusin="onFocusIn">
    <TableToolbar
      :controller="controller"
      :edit-disabled-reason="null"
      :has-selection="false"
      @refresh="controller.refresh()"
      @toggle-filters="controller.setFiltersOpen(!controller.payload.value.filtersOpen)"
    />
    <FilterBar
      v-if="controller.payload.value.filtersOpen"
      :controller="controller"
      :engine="shell.context.get('connection.engine')"
    />
    <div class="relative min-h-0 flex-1" data-testid="tableBrowser.grid">
      <ErrorBlock v-if="controller.error.value" :error="controller.error.value" class="m-2" />
      <DataGrid
        v-else-if="source"
        :source="source"
        :sort="sort"
        row-numbers
        @sort-change="(event) => controller.setSort(event.sort)"
        @header-filter="(event) => controller.headerFilter(event.column)"
      />
      <div
        v-if="controller.loading.value"
        class="text-muted-foreground absolute inset-x-0 top-0 flex items-center gap-2 p-2 text-xs"
        data-testid="tableBrowser.loading"
      >
        <CommonSpinner class="size-3" />
        {{ t('tableBrowser.tab.loading') }}
      </div>
    </div>
    <div class="flex items-center justify-between gap-2 border-t px-2 py-1">
      <StatusLine :controller="controller" />
      <TablePager :controller="controller" />
    </div>
  </div>
</template>
