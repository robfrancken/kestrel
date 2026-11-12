<script setup lang="ts">
import { CODE_FAILURE_STATUSES, type ProjectEnvironment } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import type { RunRecord } from '../stores/runs';
import DumpsView from './DumpsView.vue';
import ExceptionView from './ExceptionView.vue';
import OutputView from './OutputView.vue';
import QueriesView from './QueriesView.vue';
import RunHints from './RunHints.vue';
import ValueTree from './ValueTree.vue';
import WritesView from './WritesView.vue';

// The run's output (run-code design §6 "Output"): Result (the value, or the exception or why the run failed), Dumps,
// Output and Queries, with counts, then Writes when the run wrote (query-lens design §8). When a run finishes, the tab
// with something to show is selected (an exception selects Result). What the safety levels stopped shows above the
// result. The header's `actions` slot holds the scratchpad tab's History button.
type Tab = 'result' | 'dumps' | 'output' | 'queries' | 'writes';
const props = defineProps<{ record: RunRecord | null; environment?: ProjectEnvironment | null }>();
const { t } = useI18n();
const selected = shallowRef<Tab>('result');

const output = computed(() => props.record?.output ?? null);
/**
 * Why the run failed. A Dry run with nothing to roll back (plain PHP, or no folder) stops before the code runs; the
 * renderer always names a level, so rollbackUnavailable is that refusal here, never the old flag's "ran anyway".
 */
const failure = computed(
  () =>
    output.value?.statuses.find(
      (s) => CODE_FAILURE_STATUSES.has(s.code) || s.code === 'rollbackUnavailable',
    ) ?? null,
);
const notes = computed(() => (output.value?.statuses ?? []).filter((s) => s.code === 'truncated'));
const hasWrites = computed(
  () =>
    (output.value?.writes?.length ?? 0) > 0 ||
    (output.value?.statuses.some((s) => s.code === 'applyMismatch') ?? false),
);
const tabs = computed<Tab[]>(() => [
  'result',
  'dumps',
  'output',
  'queries',
  ...(hasWrites.value ? (['writes'] as const) : []),
]);
const counts = computed<Record<Tab, number | null>>(() => ({
  result: null,
  dumps: output.value?.dumps.length ?? 0,
  output: null,
  queries: output.value?.queries.length ?? 0,
  writes: output.value?.writes?.length ?? 0,
}));
watch(tabs, (shown) => {
  if (!shown.includes(selected.value)) selected.value = 'result';
});

/** The tab with something to show once a run is over: Result for a value, an exception or a failure. */
function pick(record: RunRecord): Tab {
  const out = record.output;
  if (out.exception || out.result || failure.value) return 'result';
  if (out.dumps.length > 0) return 'dumps';
  if (out.output.length > 0) return 'output';
  return out.queries.length > 0 ? 'queries' : 'result';
}

watch(
  () => [props.record?.runId, props.record?.finished != null] as const,
  ([, done], previous) => {
    const record = props.record;
    if (record && done && (previous?.[0] !== record.runId || previous[1] === false))
      selected.value = pick(record);
  },
  { immediate: true },
);

/** Arrow keys move between tabs (WAI-ARIA tablist). */
function onKey(event: KeyboardEvent): void {
  const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
  if (step === 0) return;
  event.preventDefault();
  const shown = tabs.value;
  const next = shown[(shown.indexOf(selected.value) + step + shown.length) % shown.length] ?? 'result';
  selected.value = next;
  (event.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
}

// Quiet tabs (UI design pass, UI-5 board "ComRun"): the selected one on a soft grey fill, the others plain.
const TAB_BASE = 'h-7 shrink-0 rounded-[7px] px-2 text-[calc(var(--suite-ui-font-size)*13/14)]';
const TAB_CLASS = {
  active: 'bg-surface-3 text-text font-medium',
  idle: 'text-text-2 hover:text-text',
} as const;
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-3" data-testid="code.output.panel">
    <div class="flex shrink-0 items-center">
      <div
        class="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
        role="tablist"
        :aria-label="t('code.output.label')"
        @keydown="onKey"
      >
        <CommonButton
          v-for="tab in tabs"
          :key="tab"
          variant="ghost"
          role="tab"
          :class="[TAB_BASE, TAB_CLASS[selected === tab ? 'active' : 'idle']]"
          :aria-selected="selected === tab"
          :tabindex="selected === tab ? 0 : -1"
          :data-tab="tab"
          :data-testid="`code.output.tab.${tab}`"
          @click="selected = tab"
        >
          {{
            !counts[tab]
              ? t(`code.output.tabs.${tab}`)
              : t(`code.output.tabs.${tab}Count`, { n: counts[tab] })
          }}
        </CommonButton>
      </div>
      <slot name="actions" />
    </div>
    <div class="ring-line-faint min-h-0 flex-1 overflow-auto rounded-[10px] ring-1" role="tabpanel">
      <template v-if="!record || !output">
        <p class="text-text-3 p-3 text-xs" data-testid="code.result.none">{{ t('code.result.none') }}</p>
      </template>
      <template v-else-if="selected === 'result'">
        <div
          v-for="(note, index) in notes"
          :key="index"
          class="bg-surface-1 text-text-2 border-line-faint border-b px-3 py-1 text-xs"
          :data-testid="`code.result.note.${note.code}`"
        >
          {{ t('code.result.truncated', { what: note.detail ?? '' }) }}
        </div>
        <RunHints :statuses="output.statuses" :target="record.target" />
        <div v-if="failure" class="grid gap-1 p-3 text-sm" data-testid="code.result.failure">
          <p class="text-danger font-medium">{{ t(`code.failure.${failure.code}`) }}</p>
          <p v-if="failure.detail" class="text-text-2 font-mono text-xs break-words">{{ failure.detail }}</p>
        </div>
        <ExceptionView v-else-if="output.exception" :exception="output.exception" :run-id="record.runId" />
        <div v-else-if="output.result" class="p-2">
          <ValueTree :key="record.runId" :node="output.result" />
        </div>
        <p v-else-if="record.finished" class="text-text-3 p-3 text-xs" data-testid="code.result.empty">
          {{ t('code.result.empty') }}
        </p>
        <p v-else class="text-text-3 p-3 text-xs" data-testid="code.result.waiting">
          {{ t('code.result.waiting') }}
        </p>
      </template>
      <DumpsView v-else-if="selected === 'dumps'" :key="`dumps-${record.runId}`" :dumps="output.dumps" />
      <OutputView v-else-if="selected === 'output'" :output="output.output" />
      <QueriesView v-else-if="selected === 'queries'" :record="record" />
      <WritesView
        v-else
        :key="`writes-${record.runId}`"
        :record="record"
        :environment="environment ?? null"
      />
    </div>
  </div>
</template>
