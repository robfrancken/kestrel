<script setup lang="ts">
import { Ban, Check, Pin, PinOff, X } from '@lucide/vue';
import { CommonButton, CommonSpinner, type CommonStatusTone } from '@suite/ui-kit';
import { computed, defineAsyncComponent, onBeforeUnmount, shallowRef, watch } from 'vue';
import { I18nT, useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import LazyFeatureComponent from '#app/shell/components/LazyFeatureComponent.vue';
import type { ResultViewDefinition } from '#app/shell/types';
import { formatBinaryBytes, formatCount, formatDuration, formatShortCount } from '../composables/display';
import { resultViewTab } from '../composables/result-views';
import type { QueryTab } from '../composables/tab-controller';
import { PLAN_TAB } from '../plan/flow';
import MessagesTab from './MessagesTab.vue';
import ResultTab from './ResultTab.vue';

// The results area (WP 2.3 item 4): the run's status line first (UI-4b: a live row count and elapsed time while the
// run streams, then "3 rows in 34 ms"), a sub-tab per row-returning statement (pinned ones from earlier runs first),
// the open result views other features contribute (WP 5.15), the visual plan once there is one (WP 5.9), and
// Messages; and why a run couldn't start. UI-21 (board NebQuery): the card's head holds the status (a tile in the run's
// tone, the row count, the time as a badge) and the sub-tabs as a segmented control.
const props = withDefaults(
  defineProps<{
    tab: QueryTab;
    /** The registered result views; only the open ones show. */ views?: readonly ResultViewDefinition[];
  }>(),
  { views: () => [] },
);
const { t } = useI18n();

// Loaded when a plan is first shown: the start-up chunk doesn't need it.
const PlanTab = defineAsyncComponent(() => import('../plan/components/PlanTab.vue'));
const plan = computed(() => props.tab.plan.value);

const openViews = computed(() => props.views.filter((v) => props.tab.resultViews.open.value.includes(v.id)));

const run = computed(() => props.tab.run.value);
const entries = computed(() => [...props.tab.pinned.value, ...(run.value?.results ?? [])]);
const active = computed(() => props.tab.flow.active.value);
const activeEntry = computed(() => entries.value.find((e) => e.info.resultId === active.value) ?? null);
const activeView = computed(() => openViews.value.find((v) => resultViewTab(v.id) === active.value) ?? null);
/** Messages is all there is to show: no tab strip, since a lone segment reads as a stray button. */
const onlyMessages = computed(
  () => entries.value.length === 0 && openViews.value.length === 0 && !plan.value,
);
const running = computed(() => props.tab.running.value && run.value !== null && !run.value.finished);

/** The streaming result's live count (the grid's row source follows query.resultProgress, ≤ 10 a second). */
const liveRows = computed(() => {
  const results = run.value?.results ?? [];
  const last = results[results.length - 1];
  return last ? last.source.rowCount.value : null;
});

/** The running statement's read progress, when its engine reports one (WP 5.5): "Read 12.3 M of ~100 M rows · 96 MiB". */
const readProgress = computed(() => {
  const progress = run.value?.messages.find((m) => m.status === 'running')?.progress;
  if (!progress) return null;
  const read = formatShortCount(progress.readRows, t);
  const bytes = formatBinaryBytes(progress.readBytes, t);
  return progress.totalRows === null
    ? t('query.results.read', { read, bytes })
    : t('query.results.readOf', { read, total: formatShortCount(progress.totalRows, t), bytes });
});

// The elapsed timer ticks four times a second while the run is going, and not at all otherwise.
const now = shallowRef(Date.now());
let timer: ReturnType<typeof setInterval> | null = null;
watch(
  running,
  (value) => {
    if (timer !== null) clearInterval(timer);
    timer = value ? setInterval(() => (now.value = Date.now()), 250) : null;
    now.value = Date.now();
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  if (timer !== null) clearInterval(timer);
});
const elapsed = computed(() =>
  run.value ? formatDuration(Math.max(0, now.value - run.value.startedAt), t) : '',
);

/** The segmented tabs' look (CommonTabsList variant="segmented", on the keyboard-driven buttons this list keeps). */
const TAB_BASE = 'h-[30px] shrink-0 rounded-[9px] px-3 text-xs';
const TAB_CLASS = {
  active:
    'bg-background text-text hover:bg-background shadow-[0_0_0_1px_var(--border),0_1px_2px_var(--line-faint)] dark:bg-surface-3 dark:hover:bg-surface-3',
  idle: 'text-text-2',
} as const;

/** The finished run's dot: success, danger for errors, warning when cancelled. */
const TONE: Record<string, CommonStatusTone> = { ok: 'success', error: 'danger', cancelled: 'warning' };
const ICON = { ok: Check, error: X, cancelled: Ban } as const;
const ICON_COLOUR: Record<CommonStatusTone, string> = {
  success: 'text-success',
  danger: 'text-danger',
  warning: 'text-warning',
  neutral: 'text-text-3',
  info: 'text-info',
};

/** The finished run in words (UI-4b, board NebQuery): "3 rows in 34 ms" for one result, else how it ended. */
const summary = computed(() => {
  const finished = run.value;
  const results = finished?.results ?? [];
  const only = results.length === 1 ? results[0] : undefined;
  if (finished?.status === 'ok' && only) {
    const n = only.source.rowCount.value;
    return { key: 'query.results.summary.rows', rows: t('query.results.rows', { n: formatCount(n) }, n) };
  }
  const status = finished?.status === 'error' || finished?.status === 'cancelled' ? finished.status : 'ok';
  return { key: `query.results.summary.${status}`, rows: '' };
});

const select = (id: string): void => {
  props.tab.flow.select(id);
};

/** Arrow keys move between sub-tabs (WAI-ARIA tablist). */
function onKey(event: KeyboardEvent): void {
  const ids = [
    ...entries.value.map((e) => e.info.resultId),
    ...openViews.value.map((v) => resultViewTab(v.id)),
    ...(plan.value ? [PLAN_TAB] : []),
    'messages',
  ];
  const index = ids.indexOf(active.value);
  const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
  if (step === 0) return;
  event.preventDefault();
  const next = ids[(index + step + ids.length) % ids.length];
  if (next === undefined) return;
  select(next);
  (event.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-tab-id="${next}"]`)?.focus();
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="query.resultsArea">
    <div
      v-if="running || run?.finished || !onlyMessages"
      class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3"
    >
      <div v-if="running" class="text-text-2 flex items-center gap-2 tabular-nums">
        <CommonSpinner class="size-3.5" aria-hidden="true" />
        <span role="status" data-testid="query.results.progress">
          {{
            liveRows === null
              ? t('query.results.running')
              : t('query.results.runningRows', { n: formatCount(liveRows) }, liveRows)
          }}
        </span>
        <span v-if="readProgress" data-testid="query.run.progress">{{ readProgress }}</span>
        <span data-testid="query.results.elapsed">{{ elapsed }}</span>
      </div>
      <!-- Calm-UI pass: an icon in the outcome's colour and one plain sentence, not a tile and a badge. -->
      <div v-else-if="run?.finished" class="text-text-2 flex items-center gap-2 tabular-nums">
        <component
          :is="ICON[run.status as keyof typeof ICON] ?? Check"
          class="size-4 shrink-0"
          :class="ICON_COLOUR[TONE[run.status] ?? 'neutral']"
          :data-tone="TONE[run.status] ?? 'neutral'"
          aria-hidden="true"
          data-testid="query.results.icon"
        />
        <I18nT :keypath="summary.key" tag="span" scope="global" data-testid="query.results.summary">
          <template #rows
            ><span class="text-text">{{ summary.rows }}</span></template
          >
          <template #duration>{{ formatDuration(run.durationMs ?? 0, t) }}</template>
        </I18nT>
      </div>
      <div
        v-if="!onlyMessages"
        class="bg-neutral-soft ml-auto flex max-w-full min-w-0 items-center gap-0.5 overflow-x-auto rounded-[12px] p-[3px]"
        role="tablist"
        :aria-label="t('query.results.label')"
        @keydown="onKey"
      >
        <CommonButton
          v-for="entry in entries"
          :key="entry.info.resultId"
          variant="ghost"
          :class="[TAB_BASE, TAB_CLASS[active === entry.info.resultId ? 'active' : 'idle']]"
          role="tab"
          :aria-selected="active === entry.info.resultId"
          :tabindex="active === entry.info.resultId ? 0 : -1"
          :data-tab-id="entry.info.resultId"
          :data-testid="`query.results.tab.${entry.info.resultId}`"
          @click="select(entry.info.resultId)"
        >
          <Pin v-if="entry.pinned" class="size-3" aria-hidden="true" />
          <!-- The statement's keyword and relation (resultTitle): SQL. -->
          <span translate="no">{{ entry.title }}</span>
        </CommonButton>
        <CommonButton
          v-for="view in openViews"
          :key="view.id"
          variant="ghost"
          :class="[TAB_BASE, TAB_CLASS[active === resultViewTab(view.id) ? 'active' : 'idle']]"
          role="tab"
          :aria-selected="active === resultViewTab(view.id)"
          :tabindex="active === resultViewTab(view.id) ? 0 : -1"
          :data-tab-id="resultViewTab(view.id)"
          :data-testid="`query.results.tab.${view.id}`"
          @click="select(resultViewTab(view.id))"
        >
          {{ t(view.title) }}
        </CommonButton>
        <CommonButton
          v-if="plan"
          variant="ghost"
          :class="[TAB_BASE, TAB_CLASS[active === PLAN_TAB ? 'active' : 'idle']]"
          role="tab"
          :aria-selected="active === PLAN_TAB"
          :tabindex="active === PLAN_TAB ? 0 : -1"
          :data-tab-id="PLAN_TAB"
          data-testid="query.results.tab.plan"
          @click="select(PLAN_TAB)"
        >
          {{ t('query.plan.tab') }}
        </CommonButton>
        <CommonButton
          variant="ghost"
          :class="[TAB_BASE, TAB_CLASS[active === 'messages' ? 'active' : 'idle']]"
          role="tab"
          :aria-selected="active === 'messages'"
          :tabindex="active === 'messages' ? 0 : -1"
          data-tab-id="messages"
          data-testid="query.results.tab.messages"
          @click="select('messages')"
        >
          {{ t('query.results.messages') }}
        </CommonButton>
      </div>
      <!-- Pin the shown result; outside the tab list, which holds only tabs (WP 3.6, A11Y-2). -->
      <CommonButton
        v-if="activeEntry"
        variant="ghost"
        size="icon-xs"
        :aria-label="activeEntry.pinned ? t('query.results.unpin') : t('query.results.pin')"
        :aria-pressed="activeEntry.pinned"
        :title="activeEntry.pinned ? t('query.results.unpin') : t('query.results.pin')"
        :data-testid="`query.results.pin.${activeEntry.info.resultId}`"
        @click="tab.flow.setPinned(activeEntry.info.resultId, !activeEntry.pinned)"
      >
        <PinOff v-if="activeEntry.pinned" class="size-3" aria-hidden="true" />
        <Pin v-else class="size-3" aria-hidden="true" />
      </CommonButton>
    </div>
    <div v-if="tab.failure.value" class="grid gap-2 p-3" data-testid="query.runError">
      <p v-if="tab.failure.value.code === 'READ_ONLY_VIOLATION'" class="text-sm">
        {{ t('query.error.readOnly') }}
      </p>
      <ErrorBlock :error="tab.failure.value" />
    </div>
    <div v-else class="min-h-0 flex-1" :role="onlyMessages ? undefined : 'tabpanel'">
      <ResultTab
        v-if="activeEntry"
        :key="activeEntry.info.resultId"
        :tab="tab"
        :entry="activeEntry"
        :counted-above="summary.rows !== ''"
      />
      <!-- A view's component loads when its sub-tab first shows (spec 03 §12). -->
      <LazyFeatureComponent
        v-else-if="activeView"
        :key="activeView.id"
        :loader="activeView.component"
        :component-props="{ host: tab.resultViews.hostFor(activeView.id) }"
      />
      <PlanTab v-else-if="plan && active === PLAN_TAB" :tab="tab" />
      <MessagesTab v-else :tab="tab" />
    </div>
  </div>
</template>
