<script setup lang="ts">
import type { IndexDef, TableStructure } from '@suite/contracts';
import {
  CommonTable,
  CommonTableBody,
  CommonTableCell,
  CommonTableHead,
  CommonTableHeader,
  CommonTableRow,
} from '@suite/ui-kit';

import { useT } from '../../composables/context';

// Indexes (WP 2.4 item 1): columns with order and expressions, unique, method and the partial WHERE.
defineProps<{ structure: TableStructure; editor: null }>();
const t = useT();

const columnsText = (index: IndexDef): string =>
  index.columns
    .map((c) => `${c.name ?? `(${c.expression ?? ''})`}${c.order ? ` ${c.order.toUpperCase()}` : ''}`)
    .join(', ');
</script>

<template>
  <div data-testid="structure.indexes">
    <p v-if="structure.indexes.length === 0" class="text-muted-foreground p-3 text-sm">
      {{ t('structure.indexes.empty') }}
    </p>
    <CommonTable v-else>
      <CommonTableHeader>
        <CommonTableRow>
          <CommonTableHead>{{ t('structure.indexes.name') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.indexes.columns') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.indexes.unique') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.indexes.method') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.indexes.where') }}</CommonTableHead>
        </CommonTableRow>
      </CommonTableHeader>
      <CommonTableBody>
        <CommonTableRow
          v-for="index in structure.indexes"
          :key="index.name"
          :data-testid="`structure.index.${index.name}`"
        >
          <CommonTableCell class="font-mono">
            {{ index.name }}
            <span v-if="index.primary" class="text-muted-foreground ml-1 text-xs">{{
              t('structure.indexes.primary')
            }}</span>
          </CommonTableCell>
          <CommonTableCell class="font-mono">{{ columnsText(index) }}</CommonTableCell>
          <CommonTableCell>{{
            index.unique ? t('structure.columns.yes') : t('structure.columns.no')
          }}</CommonTableCell>
          <CommonTableCell class="font-mono">{{ index.method ?? '' }}</CommonTableCell>
          <CommonTableCell class="font-mono">{{ index.where ?? '' }}</CommonTableCell>
        </CommonTableRow>
      </CommonTableBody>
    </CommonTable>
  </div>
</template>
