<script setup lang="ts">
import { computed } from 'vue';

// A query's time against the run's slowest (query-lens design §3.1 "Badges"): decoration only, so the time itself is
// always written beside it.
const props = defineProps<{ ms: number; maxMs: number; tone: 'idle' | 'slow' | 'group'; testId?: string }>();

const TONE = { idle: 'bg-text-3', slow: 'bg-warning', group: 'bg-danger' } as const;
const width = computed(() =>
  props.maxMs > 0 ? Math.min(100, Math.max(1, (props.ms / props.maxMs) * 100)) : 0,
);
</script>

<template>
  <span class="bg-surface-2 relative h-1.5 w-16 shrink-0 overflow-hidden rounded-full" aria-hidden="true">
    <span
      class="absolute inset-y-0 left-0 rounded-full"
      :class="TONE[tone]"
      :style="{ width: `${width}%` }"
      :data-testid="testId"
    />
  </span>
</template>
