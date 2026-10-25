<script setup lang="ts">
import StatusPill from '#app/shared/components/StatusPill.vue';
import type { Tone } from '../composables/view';

// One line of the Server's Activity: what ran, where (an environment, or the Server itself), its state in words and
// colour, and how long ago it started. The whole line opens it.
defineProps<{ title: string; detail: string; tone: Tone; state: string; age: string }>();
defineEmits<{ open: [] }>();
</script>

<template>
  <button
    type="button"
    class="hover:bg-surface-3 focus-visible:ring-ring grid w-full grid-cols-[minmax(0,1fr)_auto_3.5rem] items-center gap-3 rounded-md px-3 py-1.5 text-left text-sm outline-none focus-visible:ring-2"
    @click="$emit('open')"
  >
    <span class="flex min-w-0 items-baseline gap-2">
      <span class="text-text truncate">{{ title }}</span>
      <span class="text-text-3 truncate text-xs">{{ detail }}</span>
    </span>
    <StatusPill :tone="tone" :label="state" />
    <span class="text-text-3 text-right text-xs tabular-nums">{{ age }}</span>
  </button>
</template>
