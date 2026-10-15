<script setup lang="ts">
import { computed } from 'vue';

// Text with the characters a fuzzy match found (their indexes) in the accent's strong tone and 600 weight, so they stand
// out in a monochrome theme too.
const props = defineProps<{ text: string; indexes?: readonly number[] }>();
const parts = computed(() => {
  const matched = new Set(props.indexes ?? []);
  const out: { text: string; match: boolean }[] = [];
  [...props.text].forEach((char, index) => {
    const match = matched.has(index);
    const last = out.at(-1);
    if (last && last.match === match) last.text += char;
    else out.push({ text: char, match });
  });
  return out;
});
</script>

<template>
  <span>
    <template v-for="(part, index) in parts" :key="index">
      <span v-if="part.match" class="text-accent-strong font-semibold" data-match>{{ part.text }}</span>
      <template v-else>{{ part.text }}</template>
    </template>
  </span>
</template>
