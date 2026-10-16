<script setup lang="ts">
// A soft status pill for states the app produces (job, history, review and console outcomes; design-language design
// §3 item 4): a 5 px dot in the text colour and always a text label. Tailwind can't see dynamic class names, so
// each tone maps to complete static class strings.
type Tone = 'success' | 'warning' | 'neutral' | 'danger';
defineProps<{ tone: Tone; label: string }>();

const TONE_CLASSES: Record<Tone, string> = {
  success: 'bg-success-soft text-success',
  warning: 'bg-warning-soft text-warning',
  neutral: 'bg-neutral-soft text-neutral',
  danger: 'bg-danger-soft text-danger',
};
</script>

<template>
  <span
    class="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-px text-[calc(var(--suite-ui-font-size)*11.5/13)] leading-4 font-medium whitespace-nowrap"
    :class="TONE_CLASSES[tone]"
    :data-tone="tone"
    data-testid="shared.statusPill"
  >
    <span class="size-[5px] shrink-0 rounded-full bg-current" aria-hidden="true" />
    {{ label }}
  </span>
</template>
