<script setup lang="ts">
// Written by hand (UI design pass §1b): a count or a measure on an overview. A v2 card holding an icon tile (the `icon`
// slot, grey or in a status tone; none without the slot, as the icon-tile rule asks for most stat tiles), a big
// number (`value`), a short grey label (`label`), and under them
// an optional badge, chip or sparkline (the default slot). `interactive` makes the whole tile a button with a chevron,
// for a tile that opens what it counts; listen for `click`.
import { ChevronRight } from '@lucide/vue';

import type { StatusTone } from '#ui-kit/common/status-line/tones';
import { CARD_V2, FOCUS_RING } from '#ui-kit/lib/variants';
import { CommonIconTile } from '../icon-tile';

const {
  value,
  label,
  tone,
  interactive = false,
} = defineProps<{
  value: string | number;
  label: string;
  tone?: StatusTone;
  interactive?: boolean;
}>();
</script>

<template>
  <component
    :is="interactive ? 'button' : 'div'"
    data-slot="stat-tile"
    :type="interactive ? 'button' : undefined"
    class="flex min-w-0 flex-col items-stretch p-[16px] text-left"
    :class="[
      CARD_V2,
      interactive &&
        `${FOCUS_RING} hover:shadow-[0_0_0_1px_var(--input),0_1px_3px_var(--line-faint)] dark:hover:shadow-[0_0_0_1px_var(--input)]`,
    ]"
  >
    <span v-if="$slots.icon || interactive" class="mb-[14px] flex items-center justify-between">
      <CommonIconTile v-if="$slots.icon" :size="32" :tone="tone"><slot name="icon" /></CommonIconTile>
      <ChevronRight v-if="interactive" class="text-text-3 ml-auto size-4" aria-hidden="true" />
    </span>
    <span
      data-slot="stat-tile-value"
      class="text-text text-[calc(var(--suite-ui-font-size)*26/14)] leading-none font-semibold tracking-[-0.02em] tabular-nums"
      >{{ value }}</span
    >
    <span data-slot="stat-tile-label" class="text-text-2 mt-1 truncate text-xs">{{ label }}</span>
    <span
      v-if="$slots.default"
      data-slot="stat-tile-extra"
      class="mt-[10px] flex min-w-0 items-center gap-1.5"
    >
      <slot />
    </span>
  </component>
</template>
