<script setup lang="ts">
import { SUMMARY_MAX, type ReviewSession } from '@suite/contracts';
import { ExternalLink, Send } from '@lucide/vue';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonLabel,
  CommonTextarea,
} from '@suite/ui-kit';
import { useDebounceFn } from '@vueuse/core';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useExploreStore } from '../stores/explore';
import { useReviewStore } from '../stores/review';
import { useSessionStore } from '../stores/session';

// An exploratory session's wrap-up (review Phase 3 plan §3.2.1, PR 11, REVIEW-19): a summary, and the one comment it
// posts, previewed exactly as it will post: the core's Markdown, shown as text, so a mention, image or link the tester
// typed in the summary is there to see before it goes live (#369's note). Post sends the previewed hash; nothing else is
// posted (no review, check, status or approval), and a second wrap-up updates the same comment.
const props = defineProps<{ session: ReviewSession }>();
const { t } = useI18n();
const review = useReviewStore();
const sessions = useSessionStore();
const explore = useExploreStore();

const summary = shallowRef('');
const open = computed({
  get: () => sessions.wrapUpOpen,
  set: (value: boolean) => (sessions.wrapUpOpen = value),
});
const refresh = useDebounceFn(() => explore.previewWrapUp(summary.value), 300);

watch(
  open,
  (shown) => {
    if (!shown) return;
    explore.posted = null;
    void explore.previewWrapUp(summary.value);
  },
  { immediate: true },
);
watch(summary, () => void refresh());
// A note taken meanwhile changes what is posted: preview again.
watch(
  () => explore.notes.length,
  () => {
    if (open.value) void refresh();
  },
);

const ready = computed(
  () => explore.preview !== null && !explore.posting && props.session.state !== 'superseded',
);
// Why Post comment is off (UI clarity, pass 2), the first reason that holds: its tooltip says so.
const postWhy = computed(() => {
  if (props.session.state === 'superseded') return t('review.why.superseded');
  if (explore.posting) return t('review.why.posting');
  return explore.preview === null ? t('review.why.previewing') : undefined;
});
</script>

<template>
  <CommonDialog v-model:open="open">
    <CommonDialogContent
      class="flex max-h-[90vh] flex-col sm:max-w-3xl"
      data-testid="review.explore.wrapUpDialog"
    >
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('review.explore.wrapUpTitle') }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('review.explore.wrapUpIntro') }}</CommonDialogDescription>
      </CommonDialogHeader>
      <div class="grid min-h-0 flex-1 gap-3 overflow-auto">
        <div class="grid gap-1">
          <CommonLabel for="review-explore-summary" class="text-xs">{{
            t('review.explore.summary')
          }}</CommonLabel>
          <CommonTextarea
            id="review-explore-summary"
            v-model="summary"
            rows="4"
            :maxlength="SUMMARY_MAX"
            class="text-sm"
            aria-describedby="review-explore-summary-live"
            data-testid="review.explore.summary"
          />
          <p
            id="review-explore-summary-live"
            class="text-text-2 text-xs"
            data-testid="review.explore.summaryLive"
          >
            {{ t('review.explore.summaryLive') }}
          </p>
        </div>
        <div class="grid gap-1">
          <h3 class="text-text-2 text-xs font-medium">
            {{
              explore.preview?.mode === 'update'
                ? t('review.explore.previewUpdate')
                : t('review.explore.previewCreate')
            }}
          </h3>
          <pre
            class="bg-surface-2 text-text max-h-80 overflow-auto rounded-[var(--suite-radius-card)] p-3 font-mono text-xs break-words whitespace-pre-wrap"
            data-testid="review.explore.preview"
            >{{ explore.preview?.body ?? '' }}</pre>
        </div>
        <p
          v-if="explore.posted"
          class="text-text flex items-center gap-2 text-xs"
          role="status"
          data-testid="review.explore.posted"
        >
          <span class="flex-1">{{ t('review.explore.posted') }}</span>
          <CommonButton
            variant="outline"
            size="xs"
            data-testid="review.explore.openComment"
            @click="review.openLink(explore.posted.url)"
          >
            <ExternalLink class="size-3.5" aria-hidden="true" />
            {{ t('review.explore.openComment') }}
          </CommonButton>
        </p>
      </div>
      <CommonDialogFooter class="gap-2">
        <CommonButton variant="outline" data-testid="review.explore.close" @click="open = false">{{
          t('review.explore.close')
        }}</CommonButton>
        <CommonButton
          :disabled="!ready"
          :title="postWhy"
          data-testid="review.explore.post"
          @click="explore.post(summary)"
        >
          <Send class="size-3.5" aria-hidden="true" />
          {{ explore.preview?.mode === 'update' ? t('review.explore.postUpdate') : t('review.explore.post') }}
        </CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
