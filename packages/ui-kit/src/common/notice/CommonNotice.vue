<script setup lang="ts">
// Written by hand (UI design pass, UI-1b; the v2 alert strip of §1b): the one notice at the top of a page. A soft tint,
// an icon and one line (the default slot) in the tone's colour, and at most one secondary button (the `action` slot):
// amber when it needs you, red when something failed, grey for information. No border. The icon is decoration: the
// sentence carries the meaning.
import { CircleAlert, Info, TriangleAlert } from '@lucide/vue';

import type { NoticeTone } from './tones';

const { tone = 'info' } = defineProps<{ tone?: NoticeTone }>();

const LOOK: Record<NoticeTone, string> = {
  needsYou: 'bg-warning-soft text-warning',
  failed: 'bg-danger-soft text-danger',
  info: 'bg-neutral-soft text-text-2',
};
const ICON = { needsYou: TriangleAlert, failed: CircleAlert, info: Info } as const;
</script>

<template>
  <div
    data-slot="notice"
    :data-tone="tone"
    role="status"
    class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[12px] px-[14px] py-3"
    :class="LOOK[tone]"
  >
    <component :is="ICON[tone]" data-slot="notice-icon" class="size-[18px] shrink-0" aria-hidden="true" />
    <span data-slot="notice-text" class="min-w-0 flex-1 font-medium"><slot /></span>
    <div v-if="$slots.action" data-slot="notice-action" class="shrink-0"><slot name="action" /></div>
  </div>
</template>
