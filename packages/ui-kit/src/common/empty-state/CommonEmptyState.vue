<script setup lang="ts">
// Written by hand (UI design pass, UI-14, board "Empty states"): what an empty list or page shows. A short heading, one
// sentence on what goes here (the default slot), one main action (the `actions` slot; a second only where the board
// shows one), and an optional quiet line under them (`footnote`, e.g. "Found 4 in another app. Bring them in"). No
// illustration and no list of features. It fills its box and sits at its left, centred from top to bottom. `size`
// "page" is the board's (a landing page, 20 px heading); "panel" fits a side panel or a tab's empty pane.
const { size = 'page' } = defineProps<{ title: string; size?: 'page' | 'panel' }>();
</script>

<template>
  <div
    data-slot="empty-state"
    :data-size="size"
    class="flex h-full flex-col items-start justify-center"
    :class="size === 'page' ? 'gap-2.5 p-7' : 'gap-1.5 p-4'"
  >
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
