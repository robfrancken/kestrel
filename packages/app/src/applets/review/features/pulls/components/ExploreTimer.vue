<script setup lang="ts">
import type { ReviewSession } from '@suite/contracts';
import { Pause, Play } from '@lucide/vue';
import { CommonButton, CommonProgressRing } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useExploreTimer } from '../composables/explore-timer';
import { useExploreStore } from '../stores/explore';

// An exploratory session's timer in the page header (review Phase 3 plan §3.2.1; UI design pass v2, board AirExplore):
// a ring of the minutes spent out of the time box ("14/30"), the time to the second for screen readers, and Start,
// Pause or Resume. Past the time box the ring stays full and the time says by how much.
const props = defineProps<{ session: ReviewSession; readOnly: boolean }>();
const { t } = useI18n();
const explore = useExploreStore();
const { timer, minutes, action } = useExploreTimer(() => props.session);
const box = computed(() => props.session.explore?.minutes ?? 0);
</script>

<template>
  <div class="flex items-center gap-2">
    <CommonProgressRing
      :value="Math.min(minutes, box)"
      :max="box"
      :size="40"
      applet="review"
      :label="t('review.explore.ring', { spent: minutes, box })"
      :aria-label="t('review.explore.timerLabel')"
    />
    <span class="text-text-3 text-xs" aria-hidden="true">{{ t('review.explore.min') }}</span>
    <span class="sr-only" role="timer" data-testid="review.explore.timer">
      {{ t('review.explore.timerText', { time: timer?.shown ?? '0:00', minutes: box }) }}
      <template v-if="timer?.over !== null && timer?.over !== undefined">{{
        t('review.explore.over', { n: timer.over })
      }}</template>
    </span>
    <CommonButton
      v-if="!readOnly && action"
      variant="outline"
      data-testid="review.explore.timer.toggle"
      @click="explore.timer(action)"
    >
      <Pause v-if="action === 'pause'" class="size-3.5" aria-hidden="true" />
      <Play v-else class="size-3.5" aria-hidden="true" />
      {{ t(`review.explore.${action}`) }}
    </CommonButton>
  </div>
</template>
