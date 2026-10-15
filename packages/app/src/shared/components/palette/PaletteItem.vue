<script setup lang="ts">
import { ChevronRight } from '@lucide/vue';
import { inject, type Component } from 'vue';

import { PALETTE_POINTER } from './types';

// A palette option (design-language design §3 item 6): 44 px, an icon tile, the title (default slot) with an optional
// subtitle, and an optional trailing keycap. The highlighted one has the accent fill and its ring: flat, no glow. An
// item without an icon of its own gets a generic one, so no tile is blank.
defineProps<{ id: string; selected: boolean; icon?: Component | undefined; subtitle?: string | null }>();
const emit = defineEmits<{ highlight: []; choose: [] }>();
const pointerMoved = inject(PALETTE_POINTER, () => true);

function onMousemove(event: MouseEvent): void {
  if (pointerMoved(event)) emit('highlight');
}
</script>

<template>
  <div
    :id="id"
    role="option"
    :aria-selected="selected"
    class="flex h-[44px] cursor-default items-center gap-3 rounded-sm px-3"
    :class="selected ? 'bg-accent-soft shadow-[inset_0_0_0_1px_var(--accent-ring)]' : ''"
    @mousemove="onMousemove"
    @click="emit('choose')"
  >
    <span
      class="flex size-[28px] shrink-0 items-center justify-center rounded-sm"
      :class="selected ? 'bg-primary text-primary-foreground' : 'bg-surface-3 text-text-2'"
      aria-hidden="true"
      data-testid="shared.palette.icon"
    >
      <component :is="icon ?? ChevronRight" class="size-[15px]" />
    </span>
    <span class="flex min-w-0 flex-col">
      <span class="text-title truncate font-medium"><slot /></span>
      <span v-if="subtitle" class="text-text-2 truncate text-xs">{{ subtitle }}</span>
    </span>
    <span v-if="$slots.trailing" class="ml-auto flex shrink-0 items-center pl-2"
      ><slot name="trailing"
    /></span>
  </div>
</template>
