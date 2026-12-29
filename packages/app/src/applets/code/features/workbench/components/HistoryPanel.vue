<script setup lang="ts">
import type { CodeRunSummary, CodeScratchpadRef } from '@suite/contracts';
import { Ellipsis, X } from '@lucide/vue';
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { computed, onMounted, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { attempt } from '../composables/context';
import { formatDuration } from '../composables/format';
import {
  clearHistory,
  copyMarkdown,
  deleteRun,
  restoreCode,
  runPlace,
  runTimeLabel,
  saveMarkdown,
} from '../composables/history';
import { useHistoryStore } from '../stores/history';

// The History panel (query-lens design §6.1), beside the output: the scratchpad's stored runs, newest first, a page at
// a time, each with its time, environment, level, outcome and a non-zero exit status, duration, query count and whether
// its values were kept.
// Each run offers View, Compare…, Restore code, Copy and Save as Markdown, and Delete; Clear history… empties it. It
// reads the core's history when it opens and after each run of this scratchpad in this tab.
const props = defineProps<{
  scratchpad: CodeScratchpadRef;
  name: string;
  /** The tab's latest finished run: a new one refreshes the list. */
  finishedRunId: string | null;
}>();
const emit = defineEmits<{ view: [runId: string]; compare: [runId: string]; close: [] }>();
const { t } = useI18n();
const history = useHistoryStore();
const page = computed(() => history.page(props.scratchpad));

// A list that couldn't be read says so in the panel, with Retry, rather than looking like a history with no runs.
const failed = shallowRef(false);
const refresh = (): Promise<unknown> =>
  attempt('code.history.error.list', async () => {
    failed.value = false;
    try {
      await history.refresh(props.scratchpad);
    } catch (error) {
      failed.value = true;
      throw error;
    }
  });
onMounted(refresh);
watch(
  () => props.finishedRunId,
  (runId) => {
    if (runId !== null) void refresh();
  },
);

function level(run: CodeRunSummary): string {
  return t(`code.level.${run.level}`);
}
</script>

<template>
  <aside
    class="border-line flex h-full min-h-0 w-72 shrink-0 flex-col border-l"
    :aria-label="t('code.history.label')"
    data-testid="code.history.panel"
  >
    <div class="border-line flex h-9 shrink-0 items-center gap-1 border-b pr-1 pl-3">
      <h2 class="text-text-2 min-w-0 flex-1 text-xs font-medium">{{ t('code.history.label') }}</h2>
      <CommonButton
        variant="ghost"
        size="xs"
        class="text-text-2"
        :disabled-reason="page.runs.length === 0 ? t('code.why.noRuns') : undefined"
        data-testid="code.history.clear"
        @click="clearHistory(scratchpad, name)"
        >{{ t('code.history.clear.action') }}</CommonButton
      >
      <CommonButton
        variant="ghost"
        size="icon-xs"
        class="text-text-2"
        :aria-label="t('code.history.close')"
        :title="t('code.history.close')"
        data-testid="code.history.close"
        @click="emit('close')"
      >
        <X class="size-3.5" aria-hidden="true" />
      </CommonButton>
    </div>
    <div class="min-h-0 flex-1 overflow-auto">
      <div
        v-if="failed && page.runs.length === 0 && !page.loading"
        class="text-text-3 grid justify-items-start gap-2 p-3 text-xs"
        role="alert"
        data-testid="code.history.failed"
      >
        {{ t('code.history.failed') }}
        <CommonButton size="xs" variant="outline" data-testid="code.history.retry" @click="refresh">{{
          t('code.history.retry')
        }}</CommonButton>
      </div>
      <p
        v-else-if="page.runs.length === 0 && !page.loading"
        class="text-text-3 p-3 text-xs"
        data-testid="code.history.empty"
      >
        {{ t('code.history.empty') }}
      </p>
      <ol class="grid">
        <li
          v-for="run in page.runs"
          :key="run.runId"
          class="border-line-faint flex items-start gap-1 border-b py-1.5 pr-1 pl-3 text-xs"
          :data-testid="`code.history.run.${run.runId}`"
        >
          <!-- A plain button: the row's main action is View, and its parts are text. -->
          <button
            type="button"
            class="hover:text-text focus-visible:ring-ring grid min-w-0 flex-1 gap-0.5 rounded-sm text-left outline-none focus-visible:ring-2"
            :data-testid="`code.history.run.${run.runId}.view`"
            @click="emit('view', run.runId)"
          >
            <span class="text-text flex items-center gap-2 tabular-nums">
              <span class="min-w-0 truncate">{{ runTimeLabel(run.startedAt) }}</span>
              <span :class="run.outcome === 'ok' ? 'text-text-2' : 'text-danger'">{{
                t(`code.outcome.${run.outcome}`)
              }}</span>
              <span
                v-if="run.exitCode"
                class="text-warning shrink-0 font-mono"
                :data-testid="`code.history.run.${run.runId}.exitCode`"
                >{{ t('code.status.exitCode', { code: run.exitCode }) }}</span
              >
            </span>
            <span class="text-text-3 truncate tabular-nums">{{
              [
                runPlace(run, t),
                level(run),
                formatDuration(run.durationMs),
                t('code.lens.summary.queries', { n: run.queries.count }, run.queries.count),
              ].join(` ${t('code.status.separator')} `)
            }}</span>
            <span
              v-if="!run.valuesKept"
              class="text-text-3 italic"
              :data-testid="`code.history.run.${run.runId}.notKept`"
              >{{ t('code.history.notKept') }}</span
            >
          </button>
          <CommonDropdownMenu>
            <CommonDropdownMenuTrigger as-child>
              <CommonButton
                size="icon-xs"
                variant="ghost"
                class="text-text-3 shrink-0"
                :aria-label="t('code.history.actions', { time: runTimeLabel(run.startedAt) })"
                :title="t('code.history.actions', { time: runTimeLabel(run.startedAt) })"
                :data-testid="`code.history.run.${run.runId}.menu`"
              >
                <Ellipsis class="size-3.5" aria-hidden="true" />
              </CommonButton>
            </CommonDropdownMenuTrigger>
            <CommonDropdownMenuContent align="end">
              <CommonDropdownMenuItem
                :data-testid="`code.history.run.${run.runId}.viewItem`"
                @select="emit('view', run.runId)"
                >{{ t('code.history.view') }}</CommonDropdownMenuItem
              >
              <CommonDropdownMenuItem
                :disabled="page.runs.length < 2"
                :title="page.runs.length < 2 ? t('code.why.oneRun') : undefined"
                :data-testid="`code.history.run.${run.runId}.compare`"
                @select="emit('compare', run.runId)"
                >{{ t('code.history.compare') }}</CommonDropdownMenuItem
              >
              <CommonDropdownMenuItem
                :data-testid="`code.history.run.${run.runId}.restore`"
                @select="restoreCode(scratchpad, run.runId)"
                >{{ t('code.history.restore') }}</CommonDropdownMenuItem
              >
              <CommonDropdownMenuSeparator />
              <CommonDropdownMenuItem
                :data-testid="`code.history.run.${run.runId}.copyMarkdown`"
                @select="copyMarkdown(run.runId, name, t)"
                >{{ t('code.history.copyMarkdown') }}</CommonDropdownMenuItem
              >
              <CommonDropdownMenuItem
                :data-testid="`code.history.run.${run.runId}.saveMarkdown`"
                @select="saveMarkdown(run.runId, name, t)"
                >{{ t('code.history.saveMarkdown') }}</CommonDropdownMenuItem
              >
              <CommonDropdownMenuSeparator />
              <CommonDropdownMenuItem
                class="text-danger"
                :data-testid="`code.history.run.${run.runId}.delete`"
                @select="deleteRun(scratchpad, run)"
                >{{ t('code.history.delete.action') }}</CommonDropdownMenuItem
              >
            </CommonDropdownMenuContent>
          </CommonDropdownMenu>
        </li>
      </ol>
      <CommonButton
        v-if="page.next !== null"
        variant="ghost"
        size="sm"
        class="m-2"
        :disabled-reason="page.loading ? t('code.why.loadingRuns') : undefined"
        data-testid="code.history.more"
        @click="attempt('code.history.error.list', () => history.more(scratchpad))"
        >{{ t('code.history.more') }}</CommonButton
      >
    </div>
  </aside>
</template>
