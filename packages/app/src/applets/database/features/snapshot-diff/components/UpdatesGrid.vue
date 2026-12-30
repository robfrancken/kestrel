<script setup lang="ts">
import {} from '@suite/ui-kit';
import { ArrowRight } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import type { UpdateLine } from '../composables/model';
import DiffCell from './DiffCell.vue';

// A table's updated rows (UI-27, board NebSnapshot): one changed column a line, with the row's key in grey mono, the
// column, the value before on red and the value after on green.
defineProps<{ lines: UpdateLine[] }>();
const { t } = useI18n();
</script>

<template>
  <ul
    class="m-0 flex list-none flex-col gap-1.5 p-0"
    :aria-label="t('snapshotDiff.updated')"
    data-testid="snapshotDiff.updated"
  >
    <li
      v-for="(line, i) in lines"
      :key="i"
      class="bg-neutral-soft/60 flex min-w-0 flex-wrap items-center gap-3 rounded-[10px] px-3 py-2"
      data-testid="snapshotDiff.update"
    >
      <span class="text-text-3 font-mono text-xs" translate="no">{{ line.key }}</span>
      <span class="text-text-2 font-mono text-xs" translate="no">{{ line.column }}</span>
      <span class="ml-auto flex min-w-0 items-center gap-1.5">
        <del class="bg-danger-soft text-danger rounded-[6px] px-1.5"><DiffCell :cell="line.from" /></del>
        <span class="sr-only">{{ t('snapshotDiff.becomes') }}</span>
        <ArrowRight class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
        <span class="bg-success-soft text-success rounded-[6px] px-1.5"><DiffCell :cell="line.to" /></span>
      </span>
    </li>
  </ul>
</template>
