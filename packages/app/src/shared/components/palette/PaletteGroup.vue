<script setup lang="ts">
// A group of palette options (design-language design §3 item 6): named for screen readers, its label in small caps
// just before its first option, so scrolling that option into view brings the label along.
defineProps<{ label: string }>();
</script>

<template>
  <div role="group" :aria-label="label">
    <div
      v-if="label"
      class="text-caption text-text-3 px-2.5 pt-2.5 pb-1 font-semibold tracking-[0.06em] uppercase"
    >
      {{ label }}
    </div>
    <slot />
  </div>
</template>
