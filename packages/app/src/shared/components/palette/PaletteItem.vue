<script setup lang="ts">
import { ChevronRight } from '@lucide/vue';
import { commonAppletAccent } from '@suite/ui-kit';
import { computed, inject, type Component } from 'vue';

import { PALETTE_POINTER } from './types';

// A palette option (design-language design §3 item 6; UI design pass v2, board ShellPalette): a 26 px tile tinted in
// the applet's accent (`applet`; grey for the shell's own), the title (default slot) with an optional subtitle, and an
// optional trailing slot (the applet's name, a badge or a keycap). The highlighted one sits on a soft grey fill. An item
// without an icon of its own gets a generic one, so no tile is blank.
const props = defineProps<{
  id: string;
  selected: boolean;
  icon?: Component | undefined;
  subtitle?: string | null;
  /** The applet whose accent tints the tile; none for the shell's own. */
  applet?: string | null;
}>();
const emit = defineEmits<{ highlight: []; choose: [] }>();
const pointerMoved = inject(PALETTE_POINTER, () => true);

const tile = computed(() => {
  const colour = props.applet ? commonAppletAccent(props.applet) : 'var(--text-3)';
  return { color: colour, backgroundColor: `color-mix(in srgb, ${colour} 8%, transparent)` };
});

function onMousemove(event: MouseEvent): void {
  if (pointerMoved(event)) emit('highlight');
}
</script>

<template>
  <div
    :id="id"
    role="option"
    :aria-selected="selected"
    class="flex min-h-[42px] cursor-default items-center gap-2.5 rounded-[9px] px-2.5 py-2"
    :class="selected ? 'bg-neutral-soft' : ''"
    @mousemove="onMousemove"
    @click="emit('choose')"
  >
    <span
      class="grid size-[26px] shrink-0 place-items-center rounded-[7px]"
      :style="tile"
      aria-hidden="true"
      data-testid="shared.palette.icon"
    >
      <component :is="icon ?? ChevronRight" class="size-[13px]" />
    </span>
    <span class="flex min-w-0 flex-1 flex-col">
      <span class="text-text truncate font-medium"><slot /></span>
      <span v-if="subtitle" class="text-text-2 truncate text-xs">{{ subtitle }}</span>
    </span>
    <span v-if="$slots.trailing" class="ml-auto flex shrink-0 items-center gap-1.5 pl-2"
      ><slot name="trailing"
    /></span>
  </div>
</template>
