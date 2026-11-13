<script setup lang="ts">
// Written by hand (UI design pass §1b): progress as a ring, with "3/7" in the middle (the `label` prop replaces it). It
// is in the applet's accent (`applet`) or a status tone (`tone`, green by default) on a grey track. It is a progressbar
// for assistive technology; the consumer names it (`aria-label`, localized: ui-kit has no locale files).
import { computed } from 'vue';

import type { StatusTone } from '#ui-kit/common/status-line/tones';
import { partColor } from '#ui-kit/lib/accents';

const {
  value,
  max,
  size = 36,
  applet,
  tone = 'success',
  label,
} = defineProps<{
  value: number;
  max: number;
  size?: number;
  applet?: string;
  tone?: StatusTone;
  label?: string;
}>();

/** The ring is drawn in a 44-unit box: radius 18, stroke 5. */
const CIRCUMFERENCE = 2 * Math.PI * 18;

const done = computed(() => (max > 0 ? Math.min(Math.max(value, 0), max) : 0));
const dash = computed(() => (max > 0 ? (done.value / max) * CIRCUMFERENCE : 0));
const color = computed(() => partColor({ applet, tone }));
</script>

<template>
  <svg
    data-slot="progress-ring"
    role="progressbar"
    aria-valuemin="0"
    :aria-valuemax="max"
    :aria-valuenow="done"
    :width="size"
    :height="size"
    viewBox="0 0 44 44"
    class="shrink-0"
  >
    <circle cx="22" cy="22" r="18" fill="none" stroke="var(--neutral-soft)" stroke-width="5" />
    <circle
      v-if="dash > 0"
      data-slot="progress-ring-value"
      cx="22"
      cy="22"
      r="18"
      fill="none"
      :stroke="color"
      stroke-width="5"
      stroke-linecap="round"
      :stroke-dasharray="`${dash.toFixed(1)} ${CIRCUMFERENCE.toFixed(1)}`"
      transform="rotate(-90 22 22)"
    />
    <text
      x="22"
      y="26"
      text-anchor="middle"
      font-size="11"
      font-weight="600"
      fill="var(--foreground)"
      aria-hidden="true"
    >
      {{ label ?? `${done}/${max}` }}
    </text>
  </svg>
</template>
