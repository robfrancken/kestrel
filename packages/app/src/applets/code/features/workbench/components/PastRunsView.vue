<script setup lang="ts">
import type { CodeRunSummary, CodeScratchpadRef } from '@suite/contracts';
import { RotateCcw, ScrollText, SquareTerminal, X } from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonChip,
  CommonListCard,
  CommonListRow,
  CommonPageHeader,
  CommonSparkline,
  CommonStatTile,
  CommonTabs,
  CommonTabsList,
  CommonTabsTrigger,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useSettingsStore } from '#app/shell/stores/settings';
import { useShell } from '#app/shell/use-shell';
import { refKey, useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore } from '../stores/tabs';

// Past runs (query-lens design §6.1; UI design pass v2, board "ComHistory"): the runs this machine keeps of the
// scratchpads the window lists (its Project's, yours and shared, or those in no Project), newest first. Three stat
// tiles (runs today with the last week as a sparkline, errors, rolled back), All, Errors and Changed data as segmented
// tabs, then a card per day: each run's scratchpad, where it ran, its query count (or that it failed), what became of
// the data as a badge, and the time. A row opens the stored run. The header keeps the Project timeline's code entries.
const { t, d } = useI18n();
const shell = useShell();
const scratchpads = useScratchpadsStore();
const tabs = useWorkbenchTabsStore();
const settings = useSettingsStore();

/** How many of each scratchpad's runs are read: the most a page gives. */
const PER_SCRATCHPAD = 100;
const DAY_MS = 86_400_000;

interface Run {
  summary: CodeRunSummary;
  name: string;
}
const runs = shallowRef<readonly Run[]>([]);
const loading = shallowRef(true);

const refs = computed((): { ref: CodeScratchpadRef; name: string }[] => [
  ...scratchpads.listed.map((pad) => ({
    ref: { source: 'personal' as const, scratchpadId: pad.id },
    name: pad.name,
  })),
  ...scratchpads.list.shared.map((file) => ({
    ref: { source: 'shared' as const, projectId: file.projectId, fileName: file.fileName },
    name: file.fileName,
  })),
]);

let request = 0;
watch(
  () => refs.value.map((each) => refKey(each.ref)).join(','),
  async () => {
    const mine = ++request;
    loading.value = true;
    const pages = await Promise.all(
      refs.value.map(async ({ ref, name }) => {
        const page = await shell.core.code.history
          .list({ scratchpad: ref, limit: PER_SCRATCHPAD })
          .catch(() => null);
        return (page?.runs ?? []).map((summary) => ({ summary, name }));
      }),
    );
    if (mine !== request) return;
    runs.value = pages.flat().sort((a, b) => b.summary.startedAt.localeCompare(a.summary.startedAt));
    loading.value = false;
  },
  { immediate: true },
);

const failed = (run: Run): boolean => run.summary.outcome === 'exception' || run.summary.outcome === 'failed';
const changed = (run: Run): boolean =>
  (run.summary.level === 'write' || run.summary.level === 'apply') && (run.summary.writes?.length ?? 0) > 0;
const startOfDay = (time: number): number => {
  const day = new Date(time);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
};
const today = startOfDay(Date.now());

const stats = computed(() => {
  const week = Array.from({ length: 7 }, (_, index) => today - (6 - index) * DAY_MS);
  const perDay = week.map(
    (day) =>
      runs.value.filter((run) => {
        const at = Date.parse(run.summary.startedAt);
        return at >= day && at < day + DAY_MS;
      }).length,
  );
  return {
    today: perDay.at(-1) ?? 0,
    week: perDay,
    errors: runs.value.filter(failed).length,
    rolledBack: runs.value.filter((run) => run.summary.level === 'dryRun').length,
  };
});

type Filter = 'all' | 'errors' | 'changed';
const filter = shallowRef<Filter>('all');
const shown = computed(() =>
  runs.value.filter((run) =>
    filter.value === 'errors' ? failed(run) : filter.value === 'changed' ? changed(run) : true,
  ),
);
/** The shown runs by day, newest first: Today, Yesterday, then the date. */
const days = computed(() => {
  const groups = new Map<number, Run[]>();
  for (const run of shown.value) {
    const day = startOfDay(Date.parse(run.summary.startedAt));
    groups.set(day, [...(groups.get(day) ?? []), run]);
  }
  return [...groups.entries()].map(([day, list]) => ({
    day,
    label:
      day === today
        ? t('code.pastRuns.today')
        : day === today - DAY_MS
          ? t('code.pastRuns.yesterday')
          : d(new Date(day), { weekday: 'long', day: 'numeric', month: 'long' }),
    runs: list,
  }));
});

/** What became of the data, as the row's badge. */
function result(run: Run): { tone: 'success' | 'danger' | 'neutral' | 'info' | 'warning'; text: string } {
  const writes = run.summary.writes?.length ?? 0;
  if (failed(run)) return { tone: 'danger', text: t('code.pastRuns.result.error') };
  if (run.summary.level === 'readOnly') return { tone: 'neutral', text: t('code.pastRuns.result.readOnly') };
  if (run.summary.level === 'dryRun')
    return { tone: 'info', text: t('code.pastRuns.result.rolledBack', { n: writes }) };
  if (writes > 0) return { tone: 'warning', text: t('code.pastRuns.result.kept', { n: writes }) };
  return { tone: 'success', text: t('code.pastRuns.result.unchanged') };
}
const time = (iso: string): string => d(new Date(iso), { hour: '2-digit', minute: '2-digit' });
// Where it ran: its environment, else the core's target label. A global scratchpad's run is labelled 'local'
// (core targets.ts), which the Runs in pill calls plain PHP.
const place = (run: Run): string =>
  run.summary.environment?.name ??
  (run.summary.target === 'local' ? t('code.target.pill.plain') : run.summary.target);

function open(run: Run): void {
  void tabs.openRun(run.summary.runId, run.name);
}
const hasTimeline = computed(
  () => scratchpads.projectId !== null && shell.commands.exists('shell.openTimeline'),
);
function timeline(): void {
  if (scratchpads.projectId !== null)
    void shell.commands
      .execute('code.showRunLog', { projectId: scratchpads.projectId })
      .catch(() => undefined);
}
</script>

<template>
  <div
    class="page-panel flex h-full min-h-0 flex-col gap-5 overflow-auto pt-7 pb-8"
    data-testid="code.pastRuns"
  >
    <CommonPageHeader
      :menu-label="t('code.pastRuns.title')"
      class="items-center"
      data-testid="code.pastRuns.header"
    >
      <template #title>
        <span class="text-[calc(var(--suite-ui-font-size)*22/14)]">{{ t('code.pastRuns.title') }}</span>
      </template>
      <template #status>
        <CommonChip class="mt-1">{{
          t('code.pastRuns.kept', { n: settings.settings['code.history.maxRuns'] })
        }}</CommonChip>
      </template>
      <template v-if="hasTimeline" #actions>
        <CommonButton variant="outline" data-testid="code.pastRuns.timeline" @click="timeline">
          <ScrollText class="size-3.5" aria-hidden="true" />
          {{ t('code.pastRuns.timeline') }}
        </CommonButton>
      </template>
    </CommonPageHeader>

    <div class="grid gap-3 sm:grid-cols-3">
      <CommonStatTile
        :value="stats.today"
        :label="t('code.pastRuns.stat.today')"
        data-testid="code.pastRuns.stat.today"
      >
        <template #icon><SquareTerminal aria-hidden="true" /></template>
        <CommonSparkline :values="stats.week" :width="96" :height="24" class="mt-3" />
      </CommonStatTile>
      <CommonStatTile
        :value="stats.errors"
        :label="t('code.pastRuns.stat.errors')"
        tone="danger"
        data-testid="code.pastRuns.stat.errors"
      >
        <template #icon><X aria-hidden="true" /></template>
      </CommonStatTile>
      <CommonStatTile
        :value="stats.rolledBack"
        :label="t('code.pastRuns.stat.rolledBack')"
        tone="info"
        data-testid="code.pastRuns.stat.rolledBack"
      >
        <template #icon><RotateCcw aria-hidden="true" /></template>
      </CommonStatTile>
    </div>

    <CommonTabs v-model="filter">
      <CommonTabsList variant="segmented" :aria-label="t('code.pastRuns.filter')">
        <CommonTabsTrigger
          v-for="each in ['all', 'errors', 'changed'] as const"
          :key="each"
          :value="each"
          :data-testid="`code.pastRuns.filter.${each}`"
          @click="filter = each"
          >{{ t(`code.pastRuns.filters.${each}`) }}</CommonTabsTrigger
        >
      </CommonTabsList>
    </CommonTabs>

    <p v-if="!loading && shown.length === 0" class="text-text-3 text-sm" data-testid="code.pastRuns.empty">
      {{ t(runs.length === 0 ? 'code.pastRuns.none' : 'code.pastRuns.noneHere') }}
    </p>
    <CommonListCard
      v-for="group in days"
      :key="group.day"
      :title="group.label"
      :count="group.runs.length"
      :data-testid="`code.pastRuns.day.${group.day}`"
    >
      <ul class="grid">
        <li v-for="run in group.runs" :key="run.summary.runId">
          <CommonListRow
            interactive
            :data-testid="`code.pastRuns.run.${run.summary.runId}`"
            @click="open(run)"
          >
            <template #title>{{ run.name }}</template>
            <template #meta>
              <CommonChip translate="no" :data-testid="`code.pastRuns.run.${run.summary.runId}.place`">{{
                place(run)
              }}</CommonChip>
              <span v-if="failed(run)" class="text-danger font-mono text-xs">{{
                t(`code.status.outcome.${run.summary.outcome}`)
              }}</span>
              <CommonChip v-else-if="run.summary.queries.count > 0">{{
                t('code.pastRuns.queries', { n: run.summary.queries.count }, run.summary.queries.count)
              }}</CommonChip>
            </template>
            <template #trailing>
              <CommonBadge :tone="result(run).tone">{{ result(run).text }}</CommonBadge>
              <span
                class="text-text-3 min-w-12 text-right text-xs whitespace-nowrap tabular-nums"
                :data-testid="`code.pastRuns.run.${run.summary.runId}.time`"
                >{{ time(run.summary.startedAt) }}</span
              >
            </template>
          </CommonListRow>
        </li>
      </ul>
    </CommonListCard>
  </div>
</template>
