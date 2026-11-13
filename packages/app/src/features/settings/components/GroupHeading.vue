<script setup lang="ts">
// A group's name at the top of its card on a settings page (UI-13, Settings v2): just the name, at weight 600 (UI
// design pass, "Icon tiles: only where they carry meaning"); an h3, or an h4 under a section's own heading.
defineProps<{ text: string; nested?: boolean }>();
</script>

<template>
  <component :is="nested ? 'h4' : 'h3'" class="text-text m-0 pt-3 pb-1 text-sm font-semibold">
    {{ text }}
  </component>
</template>
