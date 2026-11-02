<script setup lang="ts">
import { engineBadge } from '../composables/format';

// The two-letter monochrome engine badge (home design H6), at row (24 px), card (32 px) or tile (40 px) size. The row
// or card around it names the connection, so the badge itself is hidden from screen readers.
withDefaults(defineProps<{ engine: string; size?: 'row' | 'card' | 'tile' }>(), { size: 'row' });

const SIZES = {
  row: 'size-6 rounded-md text-[calc(var(--suite-ui-font-size)*9.5/13)]',
  card: 'size-8 rounded-[7px] text-[calc(var(--suite-ui-font-size)*11/13)]',
  tile: 'size-10 rounded-lg text-[var(--suite-ui-font-size)]',
};
</script>

<template>
  <span
    class="border-line-strong bg-surface-2 text-text-2 flex shrink-0 items-center justify-center border font-mono font-semibold tracking-[0.02em]"
    :class="SIZES[size]"
    aria-hidden="true"
    translate="no"
    >{{ engineBadge(engine) }}</span
  >
</template>
