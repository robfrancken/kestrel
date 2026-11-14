<script setup lang="ts">
import type { ReviewCaptureSummary } from '@suite/contracts';
import { Activity } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

// A step's captures from the review window (review Phase 3 plan §3.1.1, PR 10): a badge each, "console 2 · network 3",
// that opens the capture viewer. Its label says how many were errors and failed requests. §3.6: a side-by-side window's
// captures start with their side, Base or Branch.
defineProps<{ stepId: string; title: string; captures: readonly ReviewCaptureSummary[] }>();
const emit = defineEmits<{ open: [capture: ReviewCaptureSummary] }>();
const { t } = useI18n();

function label(capture: ReviewCaptureSummary, title: string): string {
  const counts = t('review.capture.badgeLabel', {
    title,
    console: capture.counts.console,
    errors: capture.counts.errors,
    requests: capture.counts.requests,
    failed: capture.counts.failed,
  });
  return capture.side ? `${t(`review.capture.side.${capture.side}`)} · ${counts}` : counts;
}
</script>

<template>
  <ul
    v-if="captures.length > 0"
    class="flex flex-wrap items-center gap-1.5 pl-[34px]"
    :aria-label="t('review.capture.listLabel', { title })"
    :data-testid="`review.step.${stepId}.capture`"
  >
    <li v-for="capture in captures" :key="capture.id">
      <CommonButton
        variant="outline"
        size="xs"
        class="font-mono"
        :class="capture.counts.errors + capture.counts.failed > 0 ? 'text-danger' : ''"
        :aria-label="label(capture, title)"
        :title="label(capture, title)"
        :data-testid="`review.step.${stepId}.capture.${capture.id}`"
        @click="emit('open', capture)"
      >
        <Activity class="size-3.5" aria-hidden="true" />
        <span v-if="capture.side" class="font-sans font-medium">{{
          t(`review.capture.side.${capture.side}`)
        }}</span>
        {{ t('review.capture.badge', { console: capture.counts.console, network: capture.counts.requests }) }}
      </CommonButton>
    </li>
  </ul>
</template>
