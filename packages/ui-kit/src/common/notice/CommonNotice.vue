<script setup lang="ts">
// Written by hand (UI design pass, UI-1b): the one notice at the top of a page. A soft tint with a status dot, one
// sentence (the default slot) and at most one button (the `action` slot): amber when it needs you, red when something
// failed, grey for information. No border and no icon; the sentence carries the meaning.
import { CommonStatusLine, type CommonStatusTone } from '../status-line';
import type { NoticeTone } from './tones';

const { tone = 'info' } = defineProps<{ tone?: NoticeTone }>();

const TINT: Record<NoticeTone, string> = {
  needsYou: 'bg-warning-soft',
  failed: 'bg-danger-soft',
  info: 'bg-neutral-soft',
};
const DOT: Record<NoticeTone, CommonStatusTone> = { needsYou: 'warning', failed: 'danger', info: 'neutral' };
</script>

<template>
  <div
    data-slot="notice"
    :data-tone="tone"
    role="status"
    class="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg px-4 py-3"
    :class="TINT[tone]"
  >
    <CommonStatusLine :tone="DOT[tone]" class="text-text flex-1"><slot /></CommonStatusLine>
    <div v-if="$slots.action" data-slot="notice-action" class="shrink-0"><slot name="action" /></div>
  </div>
</template>
