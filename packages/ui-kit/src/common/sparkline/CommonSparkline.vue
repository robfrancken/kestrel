<script setup lang="ts">
// Written by hand (UI design pass §1b): a trend beside a number, as a 2px line with no axes, in the applet's accent
// (`applet`) or a status tone (`tone`). It is decoration (the number says it), so assistive technology skips it. Fewer
// than two values draw nothing.
import { computed } from 'vue';

import type { StatusTone } from '#ui-kit/common/status-line/tones';
import { partColor } from '#ui-kit/lib/accents';

const {
  values,
  width = 64,
  height = 20,
  applet,
  tone,
} = defineProps<{
  values: readonly number[];
  width?: number;
  height?: number;
  applet?: string;
  tone?: StatusTone;
}>();

/** Room for the 2px stroke at the top and bottom. */
const INSET = 1;

const points = computed(() => {
  const finite = values.filter(Number.isFinite);
  if (finite.length < 2) return null;
  const low = Math.min(...finite);
  const span = Math.max(...finite) - low || 1;
  const step = width / (finite.length - 1);
  return finite
    .map(
      (v, i) =>
        `${(i * step).toFixed(1)},${(INSET + (1 - (v - low) / span) * (height - 2 * INSET)).toFixed(1)}`,
    )
    .join(' ');
});
const color = computed(() => partColor({ applet, tone }));
</script>

<template>
  <svg
    v-if="points"
    data-slot="sparkline"
    aria-hidden="true"
    :width="width"
    :height="height"
    :viewBox="`0 0 ${width} ${height}`"
    class="shrink-0 overflow-visible"
  >
    <polyline
      :points="points"
      fill="none"
      :stroke="color"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
</template>
