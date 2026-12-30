<script setup lang="ts">
// Written by hand (UI design pass §1b; board OutSite, the UI polish pass of 2026-12-24): a count or a measure on an
// overview. A v2 card about 90 px tall: a short grey label (`label`, its full text in the tooltip when cut), and under
// it a big number (`value`) with an optional badge, chip or sparkline to its right (the default slot). An icon shows
// only when the caller passes one (the `icon` slot, grey or in a status tone), bare and small at the end of the label's
// line (calm-UI pass 16: no tile), so tiles with and without one keep their labels and numbers on one edge. Pass one
// only where it carries meaning: a status. `interactive` makes the whole tile a button with a chevron, for a tile that opens what it counts; listen for
// `click`.
import { ChevronRight } from '@lucide/vue';

import type { StatusTone } from '#ui-kit/common/status-line/tones';
import { TONE_COLOR } from '#ui-kit/common/status-line/tones';
import { CARD_V2, FOCUS_RING } from '#ui-kit/lib/variants';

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
    class="flex min-w-0 flex-col items-stretch gap-2 p-[16px] text-left"
    :class="[
      CARD_V2,
      interactive &&
        `${FOCUS_RING} hover:shadow-[0_0_0_1px_var(--input),0_1px_3px_var(--line-faint)] dark:hover:shadow-[0_0_0_1px_var(--input)]`,
    ]"
  >
    <span class="flex min-h-5 items-center gap-2">
      <span data-slot="stat-tile-label" class="text-text-2 min-w-0 flex-1 truncate text-xs" :title="label">{{
        label
      }}</span>
      <span
        v-if="$slots.icon"
        data-slot="stat-tile-icon"
        :data-tone="tone ?? 'neutral'"
        class="inline-flex shrink-0 [&_svg]:size-4"
        :style="{ color: TONE_COLOR[tone ?? 'neutral'] }"
        ><slot name="icon"
      /></span>
      <ChevronRight v-if="interactive" class="text-text-3 size-4 shrink-0" aria-hidden="true" />
    </span>
    <span class="flex min-w-0 items-end justify-between gap-3">
      <span
        data-slot="stat-tile-value"
        class="text-text min-w-0 text-[calc(var(--suite-ui-font-size)*26/14)] leading-[1.1] font-semibold tracking-[-0.02em] break-words tabular-nums"
        >{{ value }}</span
      >
      <span
        v-if="$slots.default"
        data-slot="stat-tile-extra"
        class="flex min-w-0 items-center justify-end gap-1.5"
      >
        <slot />
      </span>
    </span>
  </component>
</template>
