<script setup lang="ts">
import { Pin, PinOff } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '../../../../../shared/components/ErrorBlock.vue';
import { formatCount, formatDuration } from '../composables/display';
import type { QueryTab } from '../composables/tab-controller';
import MessagesTab from './MessagesTab.vue';
import ResultTab from './ResultTab.vue';

// The results area (WP 2.3 item 4): a sub-tab per row-returning statement (pinned ones from earlier runs first) and
// Messages, a live row count and elapsed time while the run streams, and why a run couldn't start.
const props = defineProps<{ tab: QueryTab }>();
const { t } = useI18n();

const run = computed(() => props.tab.run.value);
const entries = computed(() => [...props.tab.pinned.value, ...(run.value?.results ?? [])]);
const active = computed(() => props.tab.flow.active.value);
const activeEntry = computed(() => entries.value.find((e) => e.info.resultId === active.value) ?? null);
const running = computed(() => props.tab.running.value && run.value !== null && !run.value.finished);

/** The streaming result's live count (the grid's row source follows query.resultProgress, ≤ 10 a second). */
const liveRows = computed(() => {
  const results = run.value?.results ?? [];
  const last = results[results.length - 1];
  return last ? last.source.rowCount.value : null;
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
  run.value ? formatDuration(Math.max(0, now.value - run.value.startedAt)) : '',
);

const select = (id: string): void => {
  props.tab.flow.select(id);
};

/** Arrow keys move between sub-tabs (WAI-ARIA tablist). */
function onKey(event: KeyboardEvent): void {
  const ids = [...entries.value.map((e) => e.info.resultId), 'messages'];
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
    <div class="flex h-8 shrink-0 items-center gap-2 border-b px-1">
      <div
        class="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto"
        role="tablist"
        :aria-label="t('query.results.label')"
        @keydown="onKey"
      >
        <CommonButton
          v-for="entry in entries"
          :key="entry.info.resultId"
          variant="ghost"
          class="h-6 shrink-0 rounded-sm text-xs"
          :class="active === entry.info.resultId ? 'bg-accent' : ''"
          role="tab"
          :aria-selected="active === entry.info.resultId"
          :tabindex="active === entry.info.resultId ? 0 : -1"
          :data-tab-id="entry.info.resultId"
          :data-testid="`query.results.tab.${entry.info.resultId}`"
          @click="select(entry.info.resultId)"
        >
          <Pin v-if="entry.pinned" class="size-3" aria-hidden="true" />
          {{ entry.title }}
        </CommonButton>
        <CommonButton
          variant="ghost"
          class="h-6 shrink-0 rounded-sm text-xs"
          :class="active === 'messages' ? 'bg-accent' : ''"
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
      <div class="text-muted-foreground flex shrink-0 items-center gap-2 px-2 text-xs tabular-nums">
        <template v-if="running">
          <span role="status" data-testid="query.results.progress">
            {{
              liveRows === null
                ? t('query.results.running')
                : t('query.results.runningRows', { n: formatCount(liveRows) }, liveRows)
            }}
          </span>
          <span data-testid="query.results.elapsed">{{ elapsed }}</span>
        </template>
        <span v-else-if="run?.finished" data-testid="query.results.summary">
          {{
            t('query.results.summary', {
              status: t(`query.results.finished.${run.status}`),
              duration: formatDuration(run.durationMs ?? 0),
            })
          }}
        </span>
      </div>
    </div>
    <div v-if="tab.failure.value" class="grid gap-2 p-3" data-testid="query.runError">
      <p v-if="tab.failure.value.code === 'READ_ONLY_VIOLATION'" class="text-sm">
        {{ t('query.error.readOnly') }}
      </p>
      <ErrorBlock :error="tab.failure.value" />
    </div>
    <div v-else class="min-h-0 flex-1" role="tabpanel">
      <ResultTab v-if="activeEntry" :key="activeEntry.info.resultId" :tab="tab" :entry="activeEntry" />
      <MessagesTab v-else :tab="tab" />
    </div>
  </div>
</template>
