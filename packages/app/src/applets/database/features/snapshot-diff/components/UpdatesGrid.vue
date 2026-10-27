<script setup lang="ts">
import {
  CommonTable,
  CommonTableBody,
  CommonTableCell,
  CommonTableHead,
  CommonTableHeader,
  CommonTableRow,
} from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import type { UpdateLine } from '../composables/model';
import DiffCell from './DiffCell.vue';

// A table's updated rows: one changed column a line, with the row's key and the value before and after.
defineProps<{ lines: UpdateLine[] }>();
const { t } = useI18n();
</script>

<template>
  <div class="flex flex-col gap-1" data-testid="snapshotDiff.updated">
    <h4 class="text-muted-foreground text-xs font-medium">{{ t('snapshotDiff.updated') }}</h4>
    <CommonTable>
      <CommonTableHeader>
        <CommonTableRow>
          <CommonTableHead>{{ t('snapshotDiff.key') }}</CommonTableHead>
          <CommonTableHead>{{ t('snapshotDiff.column') }}</CommonTableHead>
          <CommonTableHead>{{ t('snapshotDiff.before') }}</CommonTableHead>
          <CommonTableHead>{{ t('snapshotDiff.after') }}</CommonTableHead>
        </CommonTableRow>
      </CommonTableHeader>
      <CommonTableBody>
        <CommonTableRow v-for="(line, i) in lines" :key="i" data-testid="snapshotDiff.update">
          <CommonTableCell class="font-mono text-xs whitespace-nowrap">{{ line.key }}</CommonTableCell>
          <CommonTableCell class="font-mono text-xs">{{ line.column }}</CommonTableCell>
          <CommonTableCell><DiffCell :cell="line.from" /></CommonTableCell>
          <CommonTableCell><DiffCell :cell="line.to" /></CommonTableCell>
        </CommonTableRow>
      </CommonTableBody>
    </CommonTable>
  </div>
</template>
