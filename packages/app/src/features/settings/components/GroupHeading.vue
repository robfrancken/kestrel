<script setup lang="ts">
import type { Component } from 'vue';

// A group's name at the top of its card on a settings page (UI-13, Settings v2): a small icon and the name at weight
// 600; an h3, or an h4 under a section's own heading.
defineProps<{ text: string; icon?: Component; nested?: boolean }>();
</script>

<template>
  <component
    :is="nested ? 'h4' : 'h3'"
    class="text-text m-0 flex items-center gap-2 pt-3 pb-1 text-sm font-semibold"
  >
    <component :is="icon" v-if="icon" class="text-text-3 size-4 shrink-0" aria-hidden="true" />
    {{ text }}
  </component>
</template>
