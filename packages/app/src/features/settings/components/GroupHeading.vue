<script setup lang="ts">
// A small grey heading over a group of a settings page's rows (UI-13): an h3, or an h4 under a section's own heading.
defineProps<{ text: string; nested?: boolean }>();
</script>

<template>
  <component :is="nested ? 'h4' : 'h3'" class="text-text-3 mt-7 mb-1 text-xs font-medium first:mt-0">
    {{ text }}
  </component>
</template>
