<script setup lang="ts">
import type { TableStructure } from '@suite/contracts';
import {
  CommonTable,
  CommonTableBody,
  CommonTableCell,
  CommonTableHead,
  CommonTableHeader,
  CommonTableRow,
} from '@suite/ui-kit';

import { useT } from '../../composables/context';

// Constraints (WP 2.4 item 1): check and unique constraints.
defineProps<{ structure: TableStructure; editor: null }>();
const t = useT();
</script>

<template>
  <div class="flex flex-col gap-4" data-testid="structure.constraints">
    <section>
      <h3 class="mb-1 px-2 text-sm font-medium">{{ t('structure.constraints.checks') }}</h3>
      <p v-if="structure.checks.length === 0" class="text-muted-foreground px-2 text-sm">
        {{ t('structure.constraints.noChecks') }}
      </p>
      <CommonTable v-else>
        <CommonTableHeader>
          <CommonTableRow>
            <CommonTableHead>{{ t('structure.constraints.name') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.constraints.expression') }}</CommonTableHead>
          </CommonTableRow>
        </CommonTableHeader>
        <CommonTableBody>
          <CommonTableRow
            v-for="check in structure.checks"
            :key="check.name"
            :data-testid="`structure.check.${check.name}`"
          >
            <CommonTableCell class="font-mono">{{ check.name }}</CommonTableCell>
            <CommonTableCell class="font-mono">{{ check.expression }}</CommonTableCell>
          </CommonTableRow>
        </CommonTableBody>
      </CommonTable>
    </section>
    <section>
      <h3 class="mb-1 px-2 text-sm font-medium">{{ t('structure.constraints.uniques') }}</h3>
      <p v-if="structure.uniques.length === 0" class="text-muted-foreground px-2 text-sm">
        {{ t('structure.constraints.noUniques') }}
      </p>
      <CommonTable v-else>
        <CommonTableHeader>
          <CommonTableRow>
            <CommonTableHead>{{ t('structure.constraints.name') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.constraints.columns') }}</CommonTableHead>
          </CommonTableRow>
        </CommonTableHeader>
        <CommonTableBody>
          <CommonTableRow
            v-for="unique in structure.uniques"
            :key="unique.name"
            :data-testid="`structure.unique.${unique.name}`"
          >
            <CommonTableCell class="font-mono">{{ unique.name }}</CommonTableCell>
            <CommonTableCell class="font-mono">{{ unique.columns.join(', ') }}</CommonTableCell>
          </CommonTableRow>
        </CommonTableBody>
      </CommonTable>
    </section>
  </div>
</template>
