<script setup lang="ts">
// Written by hand (UI design pass, UI-14, board "Empty states"): what an empty list or page shows. A short heading, one
// sentence on what goes here (the default slot), one main action (the `actions` slot; a second only where the board
// shows one), and an optional quiet line under them (`footnote`, e.g. "Found 4 in another app. Bring them in"). No
// illustration and no list of features. It fills its box and sits in its middle. `size` "page" is a landing page's,
// "panel" fits a side panel or a tab's empty pane. `align` "start" is for one inline in a page's flow, under the page's
// title: it keeps to the title's left edge instead (the pull requests page).
// v2 (board PatEmpty; the UI polish pass of 2026-12-24): centred, a grey tile (the `icon` slot, 52 px on a page) and
// the applet's name small (`eyebrow`) lead it; the heading is one line at 15 px and the board has no sentence, so the
// default slot is for the rare exception.
import { CommonIconTile } from '../icon-tile';

const {
  size = 'page',
  eyebrow,
  align = 'center',
} = defineProps<{
  title: string;
  size?: 'page' | 'panel';
  eyebrow?: string;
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
    <CommonIconTile v-if="$slots.icon" :size="size === 'page' ? 52 : 40"><slot name="icon" /></CommonIconTile>
    <p
      v-if="eyebrow"
      data-slot="empty-state-eyebrow"
      class="text-text-3 m-0 text-xs font-medium"
      :class="$slots.icon && 'mt-3'"
    >
      {{ eyebrow }}
    </p>
    <h3
      class="text-text leading-tight font-semibold"
      :class="[
        size === 'page' ? 'text-[calc(var(--suite-ui-font-size)*15/14)]' : 'text-sm',
        eyebrow ? 'mt-0.5' : $slots.icon && 'mt-3',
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
