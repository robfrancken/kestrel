<script setup lang="ts">
// Written by hand (UI design pass, UI-14, board "Loading and waiting"): a list that is loading shows its rows' shape,
// not a spinner. After `slowAfter` (3 s) the `waitingFor` line says what it is waiting for ("Still asking
// staging-shop for its tables…"), inside the busy region so screen readers hear it too. `label` names the region.
import { onBeforeUnmount, shallowRef } from 'vue';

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
      class="border-line-faint flex h-12 items-center gap-3 border-b"
      aria-hidden="true"
    >
      <CommonSkeleton class="size-2 rounded-full" />
      <CommonSkeleton class="h-3" :class="WIDTHS[(index - 1) % WIDTHS.length]" />
      <CommonSkeleton class="ml-auto h-3 w-16" />
    </div>
    <p v-if="slow && waitingFor" data-slot="loading-rows-waiting" class="text-text-3 mt-3 text-xs">
      {{ waitingFor }}
    </p>
  </div>
</template>
