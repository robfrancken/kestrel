<script setup lang="ts">
// Written by hand (UI design pass, UI-14, board "Empty states"): what an empty list or page shows. A short heading, one
// sentence on what goes here (the default slot), one main action (the `actions` slot; a second only where the board
// shows one), and an optional quiet line under them (`footnote`, e.g. "Found 4 in another app. Bring them in"). No
// illustration and no list of features. It fills its box and sits in its middle. `size` "page" is a landing page's,
// "panel" fits a side panel or a tab's empty pane. `align` "start" is for one inline in a page's flow, under the page's
// title: it keeps to the title's left edge instead (the pull requests page).
// v2 (board PatEmpty; the UI polish pass of 2026-12-24): centred, led by the `icon` slot; the heading is one line at
// 15 px and the board has no sentence, so the default slot is for the rare exception. Calm-UI pass 10 (2026-12-30):
// the icon is bare and grey, not in a tile, and the applet's name isn't repeated over the heading (the title bar names
// it).
const { size = 'page', align = 'center' } = defineProps<{
  title: string;
  size?: 'page' | 'panel';
  align?: 'center' | 'start';
}>();
</script>

<template>
  <div
    data-slot="empty-state"
    :data-size="size"
    :data-align="align"
    class="flex h-full flex-col justify-center"
    :class="[
      size === 'page' ? 'p-7' : 'p-4',
      align === 'center' ? 'items-center text-center' : 'items-start',
    ]"
  >
    <span
      v-if="$slots.icon"
      data-slot="empty-state-icon"
      class="text-text-3 inline-flex"
      :class="size === 'page' ? '[&_svg]:size-6' : '[&_svg]:size-5'"
      aria-hidden="true"
      ><slot name="icon"
    /></span>
    <h3
      class="text-text leading-tight font-semibold"
      :class="[
        size === 'page' ? 'text-[calc(var(--suite-ui-font-size)*15/14)]' : 'text-sm',
        $slots.icon && 'mt-3',
      ]"
    >
      {{ title }}
    </h3>
    <p v-if="$slots.default" data-slot="empty-state-description" class="text-text-2 mt-1.5 max-w-[360px]">
      <slot />
    </p>
    <div
      v-if="$slots.actions"
      data-slot="empty-state-actions"
      class="flex flex-wrap items-center gap-2"
      :class="[size === 'page' ? 'mt-4' : 'mt-3', align === 'center' && 'justify-center']"
    >
      <slot name="actions" />
    </div>
    <p v-if="$slots.footnote" data-slot="empty-state-footnote" class="text-text-3 mt-2 text-xs">
      <slot name="footnote" />
    </p>
  </div>
</template>
