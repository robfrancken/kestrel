<script setup lang="ts">
// Written by hand (UI design pass, UI-14, board "Loading and waiting"): a list that is loading shows its rows' shape,
// not a spinner. After `slowAfter` (3 s) the `waitingFor` line says what it is waiting for ("Still asking
// staging-shop for its tables…"), inside the busy region so screen readers hear it too. `label` names the region.
// v2 (board PatLoading): each row is a tile and two bars, as the list's rows will be; the waiting line is an info badge.
import { onBeforeUnmount, shallowRef } from 'vue';

import { CommonBadge } from '../badge';
import { CommonSkeleton } from '../skeleton';

const {
  rows = 5,
  slowAfter = 3000,
  waitingFor,
} = defineProps<{
  label: string;
  rows?: number;
  waitingFor?: string;
  slowAfter?: number;
}>();

const slow = shallowRef(false);
const timer = waitingFor === undefined ? undefined : setTimeout(() => (slow.value = true), slowAfter);
onBeforeUnmount(() => clearTimeout(timer));
// Rows of slightly different lengths read as a list, not as a bar chart.
const WIDTHS = ['w-2/5', 'w-1/3', 'w-1/2', 'w-1/4'];
</script>

<template>
  <div data-slot="loading-rows" role="status" aria-busy="true" :aria-label="label" class="flex flex-col">
    <div
      v-for="index in rows"
      :key="index"
      data-slot="loading-row"
      class="flex h-14 items-center gap-3"
      aria-hidden="true"
    >
      <!-- Marked with its own attribute: a data-slot here would replace the skeleton's, and with it the rule that stops
           the skeleton pulsing (styles.css). -->
      <CommonSkeleton data-loading-row-tile class="size-9 shrink-0 rounded-[10px]" />
      <span class="flex min-w-0 flex-1 flex-col gap-2">
        <CommonSkeleton class="h-3" :class="WIDTHS[(index - 1) % WIDTHS.length]" />
        <CommonSkeleton class="h-2.5 w-1/5" />
      </span>
    </div>
    <CommonBadge
      v-if="slow && waitingFor"
      tone="info"
      data-slot="loading-rows-waiting"
      class="mt-3 max-w-full"
    >
      <span class="truncate">{{ waitingFor }}</span>
    </CommonBadge>
  </div>
</template>
