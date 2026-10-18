<script setup lang="ts">
import { useId } from 'vue';

// A titled panel of the start page's side column and first run (approved design): a heading with anything beside it,
// then rows (styles.ts PANEL_ROW), then an optional footer of links.
defineProps<{ title: string; level?: 'h2' | 'h3' }>();
const headingId = useId();
</script>

<template>
  <section class="border-line bg-surface-1 overflow-hidden rounded-lg border" :aria-labelledby="headingId">
    <div class="flex items-center gap-2 px-3.5 pt-3 pb-2.5">
      <component
        :is="level ?? 'h3'"
        :id="headingId"
        class="m-0 text-[calc(var(--suite-ui-font-size)*12.5/13)] font-semibold"
        >{{ title }}</component
      >
      <slot name="aside" />
    </div>
    <slot />
    <div v-if="$slots.footer" class="border-line-faint border-t px-2.5 pt-2 pb-2.5">
      <slot name="footer" />
    </div>
  </section>
</template>
