<script setup lang="ts">
import type { ForeignKeyDef, TableStructure } from '@suite/contracts';
import {
  CommonTable,
  CommonTableBody,
  CommonTableCell,
  CommonTableHead,
  CommonTableHeader,
  CommonTableRow,
} from '@suite/ui-kit';

import { useT } from '../../composables/context';

// Foreign keys (WP 2.4 item 1): columns, the referenced table and columns, on update and on delete; plus the keys
// of other tables that point here.
defineProps<{ structure: TableStructure; editor: null }>();
const t = useT();

const target = (fk: ForeignKeyDef): string =>
  `${fk.referencedSchema ? `${fk.referencedSchema}.` : ''}${fk.referencedTable} (${fk.referencedColumns.join(', ')})`;
</script>

<template>
  <div class="flex flex-col gap-4" data-testid="structure.foreignKeys">
    <p v-if="structure.foreignKeys.length === 0" class="text-muted-foreground p-3 text-sm">
      {{ t('structure.foreignKeys.empty') }}
    </p>
    <CommonTable v-else>
      <CommonTableHeader>
        <CommonTableRow>
          <CommonTableHead>{{ t('structure.foreignKeys.name') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.foreignKeys.columns') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.foreignKeys.references') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.foreignKeys.onUpdate') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.foreignKeys.onDelete') }}</CommonTableHead>
        </CommonTableRow>
      </CommonTableHeader>
      <CommonTableBody>
        <CommonTableRow
          v-for="fk in structure.foreignKeys"
          :key="fk.name"
          :data-testid="`structure.foreignKey.${fk.name}`"
        >
          <CommonTableCell class="font-mono">{{ fk.name }}</CommonTableCell>
          <CommonTableCell class="font-mono">{{ fk.columns.join(', ') }}</CommonTableCell>
          <CommonTableCell class="font-mono">{{ target(fk) }}</CommonTableCell>
          <CommonTableCell>{{ t(`structure.foreignKeys.action.${fk.onUpdate}`) }}</CommonTableCell>
          <CommonTableCell>{{ t(`structure.foreignKeys.action.${fk.onDelete}`) }}</CommonTableCell>
        </CommonTableRow>
      </CommonTableBody>
    </CommonTable>
    <section v-if="structure.referencedBy.length > 0" data-testid="structure.referencedBy">
      <h3 class="mb-1 px-2 text-sm font-medium">{{ t('structure.foreignKeys.referencedBy') }}</h3>
      <ul class="px-2 font-mono text-xs">
        <li v-for="ref in structure.referencedBy" :key="`${ref.table}.${ref.name}`">
          {{
            t('structure.foreignKeys.referencedByItem', {
              table: `${ref.schema ? `${ref.schema}.` : ''}${ref.table}`,
              columns: ref.columns.join(', '),
              name: ref.name,
            })
          }}
        </li>
      </ul>
    </section>
  </div>
</template>
