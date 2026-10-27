<script setup lang="ts">
import type { ReviewSession } from '@suite/contracts';
import { ClipboardCopy, Trash2 } from '@lucide/vue';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { sizeText } from '../composables/evidence';
import { captureText, type CaptureTab } from '../composables/window';
import { useReviewStore } from '../stores/review';
import { useReviewWindowStore } from '../stores/window';

// A capture (review Phase 3 plan §3.1.1, PR 10): Console (level, text, source path and line) and Network (method,
// address, status, type, size, time; failed and blocked requests marked), each with Copy as text, and Delete after a
// confirmation (not on a session that was started over). Everything here came from the page, redacted by the core:
// it is shown as text nodes only, never as a link or HTML (security review of #365).
const props = defineProps<{ session: ReviewSession }>();
const { t, locale } = useI18n();
const review = useReviewStore();
const windows = useReviewWindowStore();

const shown = computed(() => windows.viewing);
const open = computed({
  get: () => shown.value !== null,
  set: (value: boolean) => {
    if (!value) void windows.view(null);
  },
});
const tab = shallowRef<CaptureTab>('console');
watch(
  () => shown.value?.id,
  () => (tab.value = 'console'),
);
const readOnly = computed(() => props.session.state === 'superseded');
const stepTitle = computed(
  () =>
    props.session.steps.find((step) => step.id === shown.value?.stepId)?.title ?? shown.value?.stepId ?? '',
);
const dropped = computed(() => shown.value?.dropped[tab.value] ?? 0);
const TABS: readonly CaptureTab[] = ['console', 'network'];

function copy(): void {
  if (shown.value) void review.copy(captureText(shown.value, tab.value), 'review.capture.copied');
}

const LEVEL_TONES = {
  error: 'text-danger',
  warn: 'text-warning',
  info: 'text-text',
  log: 'text-text',
  debug: 'text-text-3',
};
</script>

<template>
  <CommonDialog v-model:open="open">
    <CommonDialogContent class="flex max-h-[90vh] flex-col sm:max-w-5xl" data-testid="review.capture.viewer">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('review.capture.title') }}</CommonDialogTitle>
        <CommonDialogDescription class="break-all" data-testid="review.capture.caption">{{
          shown ? `${stepTitle} · ${shown.url}` : ''
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <div v-if="shown" class="flex gap-1" role="group" :aria-label="t('review.capture.tabs')">
        <CommonButton
          v-for="name in TABS"
          :key="name"
          :variant="tab === name ? 'secondary' : 'ghost'"
          size="xs"
          :aria-pressed="tab === name"
          :data-testid="`review.capture.tab.${name}`"
          @click="tab = name"
          >{{ t(`review.capture.tab.${name}`, { n: shown[name].length }) }}</CommonButton
        >
      </div>
      <div v-if="shown" class="min-h-0 flex-1 overflow-auto">
        <table v-if="tab === 'console'" class="w-full text-left font-mono text-xs">
          <thead class="text-text-3">
            <tr>
              <th class="py-1 pr-3 font-normal">{{ t('review.capture.level') }}</th>
              <th class="py-1 pr-3 font-normal">{{ t('review.capture.text') }}</th>
              <th class="py-1 font-normal">{{ t('review.capture.source') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(entry, index) in shown.console" :key="index" class="border-line border-t align-top">
              <td class="py-1 pr-3" :class="LEVEL_TONES[entry.level]">{{ entry.level }}</td>
              <td class="text-text py-1 pr-3 break-all whitespace-pre-wrap">{{ entry.text }}</td>
              <td class="text-text-2 py-1 break-all">
                {{ entry.source ? `${entry.source.url}:${entry.source.line}` : '' }}
              </td>
            </tr>
          </tbody>
        </table>
        <table v-else class="w-full text-left font-mono text-xs">
          <thead class="text-text-3">
            <tr>
              <th class="py-1 pr-3 font-normal">{{ t('review.capture.method') }}</th>
              <th class="py-1 pr-3 font-normal">{{ t('review.capture.address') }}</th>
              <th class="py-1 pr-3 font-normal">{{ t('review.capture.status') }}</th>
              <th class="py-1 pr-3 font-normal">{{ t('review.capture.type') }}</th>
              <th class="py-1 pr-3 font-normal">{{ t('review.capture.size') }}</th>
              <th class="py-1 font-normal">{{ t('review.capture.time') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="(request, index) in shown.network"
              :key="index"
              class="border-line border-t align-top"
              :class="
                request.blocked || request.failed !== null || (request.status ?? 0) >= 400
                  ? 'text-danger'
                  : 'text-text'
              "
              :data-blocked="request.blocked"
            >
              <td class="py-1 pr-3">{{ request.method }}</td>
              <td class="py-1 pr-3 break-all">
                {{ request.url }}
                <span v-if="request.blocked" class="text-text-2 block">{{
                  t('review.capture.blocked')
                }}</span>
                <span v-else-if="request.failed !== null" class="text-text-2 block">{{
                  request.failed
                }}</span>
              </td>
              <td class="py-1 pr-3">{{ request.status ?? '' }}</td>
              <td class="py-1 pr-3">{{ request.type }}</td>
              <td class="py-1 pr-3">
                {{ request.bytes === null ? '' : sizeText(request.bytes, t, locale) }}
              </td>
              <td class="py-1">
                {{ request.ms === null ? '' : t('review.capture.ms', { n: Math.round(request.ms) }) }}
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="dropped > 0" class="text-text-3 pt-2 text-xs" data-testid="review.capture.dropped">
          {{ t('review.capture.dropped', { n: dropped }, dropped) }}
        </p>
      </div>
      <CommonDialogFooter class="items-center gap-2">
        <CommonButton
          v-if="shown && !readOnly"
          variant="outline"
          data-testid="review.capture.remove"
          @click="windows.remove(shown)"
        >
          <Trash2 class="size-3.5" aria-hidden="true" />
          {{ t('review.capture.remove') }}
        </CommonButton>
        <CommonButton v-if="shown" variant="outline" data-testid="review.capture.copy" @click="copy">
          <ClipboardCopy class="size-3.5" aria-hidden="true" />
          {{ t('review.capture.copy') }}
        </CommonButton>
        <CommonButton data-testid="review.capture.close" @click="open = false">{{
          t('review.capture.close')
        }}</CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
