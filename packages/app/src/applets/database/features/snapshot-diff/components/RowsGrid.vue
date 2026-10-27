<script setup lang="ts">
import {
  CommonTable,
  CommonTableBody,
  CommonTableCell,
  CommonTableHead,
  CommonTableHeader,
  CommonTableRow,
} from '@suite/ui-kit';

import type { ShownCell } from '../composables/model';
import DiffCell from './DiffCell.vue';

// A table's inserted or deleted rows, under every column they have.
defineProps<{ title: string; testid: string; grid: { columns: string[]; rows: ShownCell[][] } }>();
</script>

<template>
  <div class="flex flex-col gap-1" :data-testid="testid">
    <h4 class="text-muted-foreground text-xs font-medium">{{ title }}</h4>
    <CommonTable>
      <CommonTableHeader>
        <CommonTableRow>
          <CommonTableHead v-for="column in grid.columns" :key="column" class="font-mono text-xs">
            {{ column }}
          </CommonTableHead>
        </CommonTableRow>
      </CommonTableHeader>
      <CommonTableBody>
        <CommonTableRow v-for="(row, r) in grid.rows" :key="r">
          <CommonTableCell v-for="(cell, c) in row" :key="c"><DiffCell :cell="cell" /></CommonTableCell>
        </CommonTableRow>
      </CommonTableBody>
    </CommonTable>
  </div>
</template>
