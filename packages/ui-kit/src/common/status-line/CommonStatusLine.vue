<script setup lang="ts">
// Written by hand (UI design pass, UI-1b): status in words, after a small dot in its tone. Colour is never the only
// signal: the sentence says what the dot shows, and the dot is hidden from screen readers.
import type { StatusTone } from './tones';

const { tone = 'neutral' } = defineProps<{ tone?: StatusTone }>();

const DOT: Record<StatusTone, string> = {
  neutral: 'bg-text-3',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
  info: 'bg-info',
};
</script>

<template>
  <div data-slot="status-line" :data-tone="tone" class="text-text-2 flex min-w-0 items-center gap-2 text-sm">
    <span data-slot="status-dot" aria-hidden="true" class="size-2 shrink-0 rounded-full" :class="DOT[tone]" />
    <span class="min-w-0"><slot /></span>
  </div>
</template>
