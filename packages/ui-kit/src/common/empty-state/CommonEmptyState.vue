<script setup lang="ts">
// Written by hand (UI design pass, UI-14, board "Empty states"): what an empty list or page shows. A short heading, one
// sentence on what goes here (the default slot), one main action (the `actions` slot; a second only where the board
// shows one), and an optional quiet line under them (`footnote`, e.g. "Found 4 in another app. Bring them in"). No
// illustration and no list of features. It fills its box and sits at its left, centred from top to bottom. `size`
// "page" is the board's (a landing page, 20 px heading); "panel" fits a side panel or a tab's empty pane.
// v2 (board PatEmpty): a 52px tile (the `icon` slot, in the `applet`'s accent or grey) and the applet's name small
// (`eyebrow`) lead it; the heading is one line and the board has no sentence, so the default slot is for the rare
// exception.
import { CommonIconTile } from '../icon-tile';

const {
  size = 'page',
  applet,
  eyebrow,
} = defineProps<{ title: string; size?: 'page' | 'panel'; applet?: string; eyebrow?: string }>();
</script>

<template>
  <div
    data-slot="empty-state"
    :data-size="size"
    class="flex h-full flex-col items-start justify-center"
    :class="size === 'page' ? 'gap-2.5 p-7' : 'gap-1.5 p-4'"
  >
    <CommonIconTile v-if="$slots.icon" :applet="applet" :size="size === 'page' ? 52 : 40" class="mb-1.5"
      ><slot name="icon"
    /></CommonIconTile>
    <p v-if="eyebrow" data-slot="empty-state-eyebrow" class="text-text-3 m-0 text-xs font-medium">
      {{ eyebrow }}
    </p>
    <h3
      class="text-text leading-tight"
      :class="
        size === 'page'
          ? 'text-[calc(var(--suite-ui-font-size)*20/14)] font-semibold'
          : 'text-title font-medium'
      "
    >
      {{ title }}
    </h3>
    <p v-if="$slots.default" data-slot="empty-state-description" class="text-text-2 max-w-[360px]">
      <slot />
    </p>
    <div
      v-if="$slots.actions"
      data-slot="empty-state-actions"
      class="mt-1.5 flex flex-wrap items-center gap-2"
    >
      <slot name="actions" />
    </div>
    <p v-if="$slots.footnote" data-slot="empty-state-footnote" class="text-text-3 mt-1.5 text-xs">
      <slot name="footnote" />
    </p>
  </div>
</template>
