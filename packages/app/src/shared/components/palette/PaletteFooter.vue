<script setup lang="ts">
import { CommonKbd } from '@suite/ui-kit';

import type { PaletteHint } from './types';

// The palette's footer (design-language design §3 item 6; UI design pass v2, board ShellPalette): keycaps for the keys
// the palette answers, each with what it does, on one grey line.
defineProps<{ hints: readonly PaletteHint[] }>();
</script>

<template>
  <div
    v-if="hints.length > 0"
    class="border-line-faint text-text-3 mt-1.5 flex flex-wrap items-center gap-3.5 border-t px-3 pt-2.5 pb-1 text-xs"
  >
    <span
      v-for="hint in hints"
      :key="hint.testid"
      class="flex items-center gap-1.5"
      :data-testid="hint.testid"
    >
      <CommonKbd v-for="key in hint.keys.split(' ')" :key="key">{{ key }}</CommonKbd>
      {{ hint.label }}
    </span>
  </div>
</template>
