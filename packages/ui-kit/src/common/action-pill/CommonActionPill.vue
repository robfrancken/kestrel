<script setup lang="ts">
// Written by hand (UI design pass §1b): unsaved changes, as a floating pill on the primary fill (near-black, near-white
// in dark mode). An amber icon (the `icon` slot replaces the default), what waits (the default slot: "3 unsaved
// changes"), an optional quiet Undo (`undoLabel`, emits `undo`; quiet by having no fill, its text at full strength) and the main button (`actionLabel`, emits `action`).
// The consumer places it, usually sticky at the bottom centre of what it is about, and passes localized labels: ui-kit
// has no locale files. The buttons' test ids follow the pill's `data-testid` (`.undo`, `.action`).
import { Zap } from '@lucide/vue';
import { useAttrs } from 'vue';

import { CommonButton } from '../button';
import { childTestId } from '../child-test-id';

defineOptions({ inheritAttrs: false });
const { actionLabel, undoLabel } = defineProps<{ actionLabel: string; undoLabel?: string }>();
const emit = defineEmits<{ undo: []; action: [] }>();
const attrs = useAttrs();
</script>

<template>
  <div
    data-slot="action-pill"
    role="status"
    class="bg-primary text-primary-foreground inline-flex items-center gap-3 rounded-full py-2 pr-2 pl-4 shadow-[0_10px_30px_var(--shadow)]"
    v-bind="attrs"
  >
    <span class="text-warning-inverse flex shrink-0 [&>svg]:size-[15px]" aria-hidden="true">
      <slot name="icon"><Zap /></slot>
    </span>
    <span data-slot="action-pill-text" class="text-xs"><slot /></span>
    <CommonButton
      v-if="undoLabel"
      variant="ghost"
      class="text-primary-foreground hover:bg-primary-foreground/10 hover:text-primary-foreground dark:hover:bg-primary-foreground/10 h-[30px] rounded-[9px] px-3"
      :data-testid="childTestId(attrs, 'undo')"
      @click="emit('undo')"
      >{{ undoLabel }}</CommonButton
    >
    <CommonButton
      class="bg-primary-foreground text-primary hover:bg-primary-foreground/90 h-[30px] rounded-full px-[14px] font-semibold"
      :data-testid="childTestId(attrs, 'action')"
      @click="emit('action')"
      >{{ actionLabel }}</CommonButton
    >
  </div>
</template>
