<script setup lang="ts">
// Written by hand (UI design pass §1b): a row of a list card. A lead (the `lead` slot: an icon tile or an avatar), a
// 500-weight title (`title` or the `title` slot) with facts under it (the `meta` slot: chips, badges, a time), then
// badges, a ring or a chevron on the right (the `trailing` slot). `interactive` makes the whole row a button with a
// chevron after the trailing slot; listen for `click`.
import { ChevronRight } from '@lucide/vue';

import { FOCUS_RING } from '#ui-kit/lib/variants';

const { title, interactive = false } = defineProps<{ title?: string; interactive?: boolean }>();
</script>

<template>
  <component
    :is="interactive ? 'button' : 'div'"
    data-slot="list-row"
    :type="interactive ? 'button' : undefined"
    class="flex w-full min-w-0 items-center gap-3 rounded-[10px] px-3 py-[10px] text-left"
    :class="interactive && `hover:bg-accent-soft transition-colors ${FOCUS_RING}`"
  >
    <span v-if="$slots.lead" data-slot="list-row-lead" class="flex shrink-0 items-center"
      ><slot name="lead"
    /></span>
    <span class="flex min-w-0 flex-1 flex-col">
      <span data-slot="list-row-title" class="text-text truncate font-medium"
        ><slot name="title">{{ title }}</slot></span
      >
      <span
        v-if="$slots.meta"
        data-slot="list-row-meta"
        class="mt-1 flex min-w-0 flex-wrap items-center gap-1.5"
        ><slot name="meta"
      /></span>
    </span>
    <span
      v-if="$slots.trailing || interactive"
      data-slot="list-row-trailing"
      class="flex shrink-0 items-center gap-2"
    >
      <slot name="trailing" />
      <ChevronRight v-if="interactive" class="text-text-3 size-4" aria-hidden="true" />
    </span>
  </component>
</template>
