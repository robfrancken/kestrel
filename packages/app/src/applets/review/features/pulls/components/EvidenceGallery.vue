<script setup lang="ts">
import type { ReviewCaptureSummary, ReviewEvidence, ReviewSession } from '@suite/contracts';
import { ArrowLeft, Camera, Download, Lock, Play } from '@lucide/vue';
import {
  CommonButton,
  CommonCard,
  CommonChip,
  CommonIconTile,
  CommonPageHeader,
  CommonTabs,
  CommonTabsList,
  CommonTabsTrigger,
} from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useSettingsStore } from '#app/shell/stores/settings';
import { provideEvidenceImages } from '../composables/images';
import { useHostText } from '../composables/nouns';
import { useEvidenceStore } from '../stores/evidence';
import { useReviewStore } from '../stores/review';
import { useSessionStore } from '../stores/session';
import { useReviewWindowStore } from '../stores/window';
import CaptureViewer from './CaptureViewer.vue';
import EvidenceViewer from './EvidenceViewer.vue';

// A session's evidence on one page (review Phase 2 plan §3.4, Phase 3 plan §3.1.1; UI design pass v2, board
// AirEvidence), in place of the session: Back, the camera tile, "Evidence" with the pull request, how many items and how
// long screenshots are kept, Export evidence…; All, Screenshots and Captures as tabs with counts; then a card for each,
// newest first: a light tile for a screenshot, a dark one with play for the review window's capture, its step, its kind
// and the time. A card opens its viewer. One grey line says what stays on this computer.
const props = defineProps<{ session: ReviewSession }>();
const { t, d } = useI18n();
const ht = useHostText();
const review = useReviewStore();
const sessions = useSessionStore();
const evidence = useEvidenceStore();
const windows = useReviewWindowStore();
const settings = useSettingsStore();
provideEvidenceImages(
  () => evidence.items,
  (item) => evidence.read(item),
);

type Tab = 'all' | 'screenshots' | 'captures';
const tab = shallowRef<Tab>('all');
type Card =
  | { kind: 'screenshot'; id: string; stepId: string; at: string; item: ReviewEvidence }
  | { kind: 'capture'; id: string; stepId: string; at: string; item: ReviewCaptureSummary };
const screenshots = computed((): Card[] =>
  evidence.items.map((item) => ({
    kind: 'screenshot',
    id: item.id,
    stepId: item.stepId,
    at: item.createdAt,
    item,
  })),
);
const captures = computed((): Card[] =>
  windows.captures.map((item) => ({
    kind: 'capture',
    id: item.id,
    stepId: item.stepId,
    at: item.createdAt,
    item,
  })),
);
const counts = computed(() => ({
  all: screenshots.value.length + captures.value.length,
  screenshots: screenshots.value.length,
  captures: captures.value.length,
}));
const shown = computed(() => {
  const all =
    tab.value === 'screenshots'
      ? screenshots.value
      : tab.value === 'captures'
        ? captures.value
        : [...screenshots.value, ...captures.value];
  return [...all].sort((a, b) => b.at.localeCompare(a.at));
});

/** "Step 3 · Refund two orders at once", or the charter's for an exploratory session. */
function stepName(stepId: string): string {
  const index = props.session.steps.findIndex((step) => step.id === stepId);
  const step = props.session.steps[index];
  return step
    ? t('review.evidence.page.step', { n: index + 1, title: step.title })
    : t('review.explore.charter');
}
const time = (iso: string): string => d(new Date(iso), { hour: '2-digit', minute: '2-digit' });

function open(card: Card): void {
  if (card.kind === 'screenshot') evidence.view(card.item);
  else void windows.view(card.item);
}
</script>

<template>
  <section
    class="grid gap-5"
    :aria-label="t('review.evidence.page.title')"
    data-testid="review.evidence.page"
  >
    <CommonPageHeader
      :menu-label="t('review.evidence.page.title')"
      class="items-center"
      data-testid="review.evidence.header"
    >
      <template #breadcrumb>
        <CommonButton
          variant="link"
          size="xs"
          class="text-text-2 h-auto p-0 text-xs"
          data-testid="review.evidence.back"
          @click="evidence.gallery = false"
        >
          <ArrowLeft class="size-3.5" aria-hidden="true" />
          {{ ht('review.pull.number', { n: session.number }) }}
        </CommonButton>
      </template>
      <template #lead>
        <CommonIconTile applet="review" :size="44"><Camera aria-hidden="true" /></CommonIconTile>
      </template>
      <template #title>
        <span class="text-[calc(var(--suite-ui-font-size)*22/14)]">{{
          t('review.evidence.page.title')
        }}</span>
      </template>
      <template #status>
        <div class="mt-1 flex flex-wrap items-center gap-2">
          <CommonChip translate="no"
            >{{ ht('review.pull.number', { n: session.number }) }}
            {{ sessions.detail?.title ?? '' }}</CommonChip
          >
          <CommonChip data-testid="review.evidence.page.count">{{
            t('review.evidence.page.items', { n: counts.all }, counts.all)
          }}</CommonChip>
          <CommonChip>{{
            t('review.evidence.page.kept', { n: settings.settings['review.evidence.retentionDays'] })
          }}</CommonChip>
        </div>
      </template>
      <template #actions>
        <CommonButton
          variant="outline"
          :disabled-reason="evidence.items.length === 0 ? t('review.why.noScreenshots') : undefined"
          data-testid="review.evidence.page.export"
          @click="review.runCommand('review.exportEvidence')"
        >
          <Download class="size-3.5" aria-hidden="true" />
          {{ t('review.evidence.page.export') }}
        </CommonButton>
      </template>
    </CommonPageHeader>

    <CommonTabs v-model="tab">
      <CommonTabsList variant="segmented" :aria-label="t('review.evidence.page.kinds')">
        <CommonTabsTrigger
          v-for="each in ['all', 'screenshots', 'captures'] as const"
          :key="each"
          :value="each"
          class="gap-1.5"
          :data-testid="`review.evidence.page.tab.${each}`"
        >
          {{ t(`review.evidence.page.tab.${each}`) }}
          <span
            v-if="counts[each] > 0"
            class="rounded-full px-1.5 text-[11px] leading-[18px] tabular-nums"
            :class="tab === each ? 'bg-text text-background' : 'bg-surface-3 text-text-2'"
            >{{ counts[each] }}</span
          >
        </CommonTabsTrigger>
      </CommonTabsList>
    </CommonTabs>

    <p v-if="shown.length === 0" class="text-text-3 text-sm" data-testid="review.evidence.page.empty">
      {{ t('review.evidence.page.empty') }}
    </p>
    <ul v-else class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="review.evidence.page.grid">
      <li v-for="card in shown" :key="`${card.kind}:${card.id}`">
        <CommonCard
          class="h-full gap-2.5 p-2.5"
          :data-testid="`review.evidence.page.${card.kind}.${card.id}`"
        >
          <button
            type="button"
            class="focus-visible:ring-ring grid aspect-[16/9] w-full place-items-center rounded-[10px] outline-none focus-visible:ring-2"
            :class="
              card.kind === 'screenshot'
                ? 'from-surface-3 to-surface-2 text-text-2 bg-gradient-to-br'
                : 'bg-primary text-primary-foreground'
            "
            :aria-label="t(`review.evidence.page.open.${card.kind}`, { step: stepName(card.stepId) })"
            :data-testid="`review.evidence.page.${card.kind}.${card.id}.open`"
            @click="open(card)"
          >
            <component :is="card.kind === 'screenshot' ? Camera : Play" class="size-5" aria-hidden="true" />
          </button>
          <div class="grid gap-1 px-1 pb-0.5">
            <span class="text-text truncate text-sm font-medium" :title="stepName(card.stepId)">{{
              stepName(card.stepId)
            }}</span>
            <span class="flex flex-wrap items-center gap-1.5">
              <CommonChip>{{
                card.kind === 'screenshot'
                  ? t('review.evidence.page.kind.screenshot')
                  : t(
                      'review.evidence.page.kind.capture',
                      { n: card.item.counts.requests },
                      card.item.counts.requests,
                    )
              }}</CommonChip>
              <span class="text-text-3 text-xs">{{ time(card.at) }}</span>
            </span>
          </div>
        </CommonCard>
      </li>
    </ul>

    <p
      class="bg-surface-2 text-text-2 flex items-center gap-2 justify-self-start rounded-[10px] px-3 py-2 text-xs"
      data-testid="review.evidence.page.privacy"
    >
      <Lock class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
      {{ t('review.evidence.page.privacy') }}
    </p>
    <EvidenceViewer :session="session" />
    <CaptureViewer :session="session" />
  </section>
</template>
