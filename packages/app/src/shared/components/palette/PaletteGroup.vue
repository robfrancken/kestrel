<script setup lang="ts">
// A group of palette options (design-language design §3 item 6; UI design pass v2, board ShellPalette): named for
// screen readers, its label small and grey in sentence case just before its first option, so scrolling that option into
// view brings the label along.
defineProps<{ label: string }>();
</script>

<template>
  <div role="group" :aria-label="label">
    <div v-if="label" class="text-text-3 px-3 pt-2.5 pb-1 text-[calc(var(--suite-ui-font-size)*12/14)]">
      {{ label }}
    </div>
    <slot />
  </div>
</template>
