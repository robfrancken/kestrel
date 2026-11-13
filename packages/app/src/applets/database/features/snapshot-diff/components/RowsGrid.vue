<script setup lang="ts">
import { Minus, Plus } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import type { ShownCell } from '../composables/model';
import DiffCell from './DiffCell.vue';

// A table's inserted or deleted rows (UI-27, board NebSnapshot): one tinted line a row, green with a plus for an
// inserted one, red with a minus for a deleted one, its values joined by " · ". Each value names its column for screen
// readers and in its tooltip.
defineProps<{
  title: string;
  testid: string;
  kind: 'inserted' | 'deleted';
  grid: { columns: string[]; rows: ShownCell[][] };
}>();
const { t } = useI18n();
</script>

<template>
  <ul class="m-0 flex list-none flex-col gap-1.5 p-0" :aria-label="title" :data-testid="testid">
    <li
      v-for="(row, r) in grid.rows"
      :key="r"
      class="flex min-w-0 items-center gap-2 rounded-[10px] px-3 py-2 font-mono text-xs"
      :class="kind === 'inserted' ? 'bg-success-soft text-success' : 'bg-danger-soft text-danger'"
    >
      <component :is="kind === 'inserted' ? Plus : Minus" class="size-3.5 shrink-0" aria-hidden="true" />
      <span class="flex min-w-0 flex-wrap items-center gap-x-1.5">
        <template v-for="(cell, c) in row" :key="c">
          <span v-if="c > 0" aria-hidden="true">{{ t('snapshotDiff.separator') }}</span>
          <span :title="grid.columns[c]"
            ><span class="sr-only">{{ `${grid.columns[c]}: ` }}</span
            ><DiffCell :cell="cell"
          /></span>
        </template>
      </span>
    </li>
  </ul>
</template>
