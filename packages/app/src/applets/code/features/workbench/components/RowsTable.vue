<script setup lang="ts">
import { DataGrid, type GridColumn, type RowSource } from '@suite/grid';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { gridLabels } from '#app/shared/grid/labels';
import { columnKind, type RowsTableData } from '../composables/rows';

// View as table (run-code design §6, CM3): the rows in the database applet's grid, from memory and read-only.
const props = defineProps<{ table: RowsTableData; name: string }>();
const { t } = useI18n();

const source = computed<RowSource>(() => {
  const { columns, rows } = props.table;
  const gridColumns: GridColumn[] = columns.map((name, index) => ({
    key: name,
    name,
    typeName: '',
    kind: columnKind(rows, index),
  }));
  return {
    columns: shallowRef(gridColumns),
    rowCount: shallowRef(rows.length),
    complete: shallowRef(true),
    version: shallowRef(0),
    getRow: (index) => rows[index],
    ensureRange: () => Promise.resolve(),
  };
});
const labels = computed(() => gridLabels(t, 'code.grid', t('code.grid.gridName', { name: props.name })));
</script>

<template>
  <div
    class="border-line h-64 min-h-0 overflow-hidden rounded-[var(--suite-radius-card)] border font-sans"
    data-testid="code.rowsTable"
  >
    <DataGrid :source="source" :labels="labels" read-only row-numbers />
  </div>
</template>
