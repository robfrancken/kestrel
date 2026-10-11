<script setup lang="ts">
import type { ColumnDef, TableStructure } from '@suite/contracts';
import {
  CommonTable,
  CommonTableBody,
  CommonTableCell,
  CommonTableHead,
  CommonTableHeader,
  CommonTableRow,
} from '@suite/ui-kit';
import { KeyRound } from '@lucide/vue';

import { useT } from '../../composables/context';

// Columns (WP 2.4 item 1): name, type, nullable, default, auto-increment or identity, comment and collation.
// Generated columns are shown with their expression and are always read-only in v1.
defineProps<{ structure: TableStructure; editor: null }>();
const t = useT();

function increment(column: ColumnDef): string {
  if (column.identity) return t(`structure.columns.identity.${column.identity}`);
  return column.autoIncrement ? t('structure.columns.yes') : '';
}
</script>

<template>
  <div data-testid="structure.columns">
    <CommonTable>
      <CommonTableHeader>
        <CommonTableRow>
          <CommonTableHead class="w-8"
            ><span class="sr-only">{{ t('structure.columns.primaryKey') }}</span></CommonTableHead
          >
          <CommonTableHead>{{ t('structure.columns.name') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.columns.type') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.columns.nullable') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.columns.default') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.columns.autoIncrement') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.columns.comment') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.columns.collation') }}</CommonTableHead>
        </CommonTableRow>
      </CommonTableHeader>
      <CommonTableBody>
        <CommonTableRow
          v-for="column in structure.columns"
          :key="column.name"
          :data-testid="`structure.column.${column.name}`"
          :data-type="column.dataType"
          :data-generated="column.generated ? 'true' : 'false'"
        >
          <CommonTableCell>
            <span
              v-if="column.isPrimaryKey"
              class="inline-flex items-center gap-0.5 text-amber-600 dark:text-amber-400"
            >
              <KeyRound class="size-3.5" aria-hidden="true" />
              <span class="text-[10px] font-semibold">{{ t('structure.columns.pk') }}</span>
            </span>
          </CommonTableCell>
          <CommonTableCell class="font-mono">{{ column.name }}</CommonTableCell>
          <CommonTableCell class="font-mono">{{ column.dataType }}</CommonTableCell>
          <CommonTableCell>{{
            column.nullable ? t('structure.columns.yes') : t('structure.columns.no')
          }}</CommonTableCell>
          <CommonTableCell class="font-mono">
            <template v-if="column.generated">{{
              t(
                column.generated.stored ? 'structure.columns.generatedStored' : 'structure.columns.generated',
                {
                  expression: column.generated.expression,
                },
              )
            }}</template>
            <template v-else>{{ column.default ?? '' }}</template>
          </CommonTableCell>
          <CommonTableCell>{{ increment(column) }}</CommonTableCell>
          <CommonTableCell>{{ column.comment ?? '' }}</CommonTableCell>
          <CommonTableCell class="font-mono">{{ column.collation ?? '' }}</CommonTableCell>
        </CommonTableRow>
      </CommonTableBody>
    </CommonTable>
  </div>
</template>
