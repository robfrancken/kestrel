<script setup lang="ts">
import { CommonKbd } from '@suite/ui-kit';

import type { PaletteHint } from './types';

// The palette's footer (design-language design §3 item 6): a keycap for each action the highlighted item supports; with
// more than one, the last sits at the right.
defineProps<{ hints: readonly PaletteHint[] }>();
</script>

<template>
  <div
    v-if="hints.length > 0"
    class="border-line text-text-3 flex flex-wrap items-center gap-[14px] border-t px-4 py-2.5 text-xs"
  >
    <span
      v-for="(hint, index) in hints"
      :key="hint.testid"
      class="flex items-center gap-1.5"
      :class="{ 'ml-auto': hints.length > 1 && index === hints.length - 1 }"
      :data-testid="hint.testid"
    >
      <CommonKbd>{{ hint.keys }}</CommonKbd>
      {{ hint.label }}
    </span>
  </div>
</template>
