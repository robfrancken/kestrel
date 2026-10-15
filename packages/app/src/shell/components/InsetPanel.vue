<script setup lang="ts">
// The main panel (design-language design §3 item 3, §2.4 depth) under the welcome view: inset on the frame with a
// hairline border and the panel radius at the top, open at the bottom where the status bar meets it; no shadow. The
// workspace draws the same surface on its splitter panels (ShellLayout.vue). `flush`: nothing to its left (no rail),
// so it keeps a gap from the window's edge.
defineProps<{ flush?: boolean }>();
</script>

<template>
  <div
    class="bg-surface-2 border-line mr-[10px] flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-t-[var(--suite-radius-panel)] border border-b-0"
    :class="{ 'ml-[10px]': flush }"
    data-testid="shell.inset"
  >
    <slot />
  </div>
</template>
