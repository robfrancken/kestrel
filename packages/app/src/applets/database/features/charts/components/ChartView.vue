<script setup lang="ts">
import { CommonBadge, CommonButton, CommonCard, CommonSpinner, CommonStatusLine } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import type { ResultViewHost } from '#app/shell/types';
import { useShell } from '#app/shell/use-shell';
import { plotLabels } from '../composables/labels';
import type { ChartNotice } from '../composables/notices';
import type { ChartDrawn } from '../composables/session';
import { useChartsStore } from '../stores/charts';
import ChartConfig from './ChartConfig.vue';
import { chartHeadline } from '../composables/headline';
import ChartPlot from './ChartPlot.vue';
import ChartTable from './ChartTable.vue';
import ChartToolbar from './ChartToolbar.vue';

// The Chart sub-tab (WP 5.15 plan §2.6, §2.7; UI-15, board NebCharts): the toolbar, the notices as quiet lines in
// words, the plot or its data as a table (or the state the chart is in), and the settings at the right; UI-27 (board
// NebCharts): the plot and the settings each in a card. Its session outlives the sub-tab's component, which mounts only while
// it shows.
const props = defineProps<{ host: ResultViewHost }>();
const { t, locale } = useI18n();
const shell = useShell();
const session = useChartsStore().ensure(props.host, shell);
const { status, spec, data, state, error, source, notices } = session;
const configOpen = shallowRef(true);

const labels = computed(() => (spec.value ? plotLabels(t, spec.value) : null));
/** The pie's own notice joins the session's once the plot knows how many it left out. */
const pieExcluded = shallowRef(0);
const shown = computed<ChartNotice[]>(() =>
  pieExcluded.value > 0 && spec.value?.type === 'pie'
    ? [...notices.value, { kind: 'pieNegative', numbers: { n: pieExcluded.value } }]
    : notices.value,
);

/** A notice's text: its numbers grouped as the locale writes them, and the plural form by its count. */
function noticeText(notice: ChartNotice): string {
  const numbers = Object.fromEntries(
    Object.entries(notice.numbers).map(([key, n]) => [key, n.toLocaleString(locale.value)]),
  );
  const count = notice.numbers.rows ?? notice.numbers.n ?? 1;
  return t(`charts.notice.${notice.kind}`, numbers, count);
}
const rows = computed(() => source.value?.rowCount ?? 0);

/** The big number over the chart and its change badge (UI-27, board NebCharts). */
const headline = computed(() =>
  status.value === 'ready' && spec.value && data.value ? chartHeadline(spec.value, data.value) : null,
);
const total = computed(() =>
  headline.value
    ? new Intl.NumberFormat(locale.value, { notation: 'compact', maximumFractionDigits: 1 }).format(
        headline.value.total,
      )
    : '',
);
const change = computed(() => {
  const moved = headline.value?.change;
  if (!moved) return null;
  const ratio = new Intl.NumberFormat(locale.value, {
    style: 'percent',
    maximumFractionDigits: 0,
    signDisplay: 'exceptZero',
  }).format(moved.ratio);
  return {
    tone: moved.ratio < 0 ? ('danger' as const) : ('success' as const),
    text: t('charts.headline.change', { change: ratio, at: moved.at ?? t('charts.null') }),
  };
});
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="charts.view" :data-status="status">
    <ChartToolbar :session="session" :config-open="configOpen" @toggle-config="configOpen = !configOpen" />
    <div v-if="shown.length > 0" class="flex flex-col gap-1 px-4 pb-2">
      <CommonStatusLine
        v-for="notice in shown"
        :key="notice.kind"
        :tone="notice.kind === 'skipped' || notice.kind === 'pieNegative' ? 'warning' : 'neutral'"
        :data-testid="`charts.notice.${notice.kind}`"
        >{{ noticeText(notice) }}</CommonStatusLine
      >
    </div>
    <div class="flex min-h-0 flex-1 gap-3 px-4 pb-4">
      <CommonCard class="min-w-0 flex-1 gap-0 overflow-hidden py-0">
        <EmptyState
          v-if="status === 'noResult'"
          :title="t('charts.state.noResult')"
          :description="t('charts.state.runHelp')"
          :action="{ label: t('charts.state.run'), commandId: 'query.runAll' }"
          data-testid="charts.empty"
        />
        <EmptyState
          v-else-if="status === 'closed'"
          :title="t('charts.state.closed')"
          :description="t('charts.state.runHelp')"
          :action="{ label: t('charts.state.run'), commandId: 'query.runAll' }"
          data-testid="charts.closed"
        />
        <EmptyState
          v-else-if="status === 'nothing'"
          :title="t('charts.state.nothing')"
          data-testid="charts.nothing"
        />
        <EmptyState
          v-else-if="status === 'noRows'"
          :title="t('charts.state.noRows')"
          data-testid="charts.noRows"
        />
        <div
          v-else-if="status === 'waiting' || status === 'loading'"
          class="flex h-full flex-col items-center justify-center gap-3"
          data-testid="charts.progress"
        >
          <CommonSpinner class="size-5" />
          <p class="text-text-2">
            {{
              status === 'waiting'
                ? t('charts.state.waiting')
                : t('charts.state.loading', { n: rows.toLocaleString(locale) }, rows)
            }}
          </p>
          <CommonButton
            v-if="status === 'loading'"
            size="sm"
            variant="outline"
            data-testid="charts.progress.cancel"
            @click="session.cancel()"
          >
            {{ t('charts.state.cancel') }}
          </CommonButton>
        </div>
        <div
          v-else-if="status === 'cancelled'"
          class="flex h-full flex-col items-center justify-center gap-3"
          data-testid="charts.cancelled"
        >
          <p class="text-title">{{ t('charts.state.cancelled') }}</p>
          <CommonButton size="sm" data-testid="charts.cancelled.retry" @click="session.retry()">
            {{ t('charts.state.retry') }}
          </CommonButton>
        </div>
        <div
          v-else-if="status === 'failed' && error"
          class="flex flex-col gap-3 p-4"
          data-testid="charts.error"
        >
          <ErrorBlock :error="error" :title="t('charts.state.error')" />
          <div>
            <CommonButton size="sm" data-testid="charts.error.retry" @click="session.retry()">
              {{ t('charts.state.retry') }}
            </CommonButton>
          </div>
        </div>
        <template v-else-if="status === 'ready' && data && spec && labels">
          <ChartTable v-if="state.show === 'data'" :data="data" :labels="labels" :locale="locale" />
          <div
            v-else-if="headline"
            class="flex shrink-0 flex-col items-start gap-1 px-5 pt-4"
            data-testid="charts.headline"
          >
            <span class="text-text-2 text-xs" translate="no">{{
              t('charts.headline.caption', { series: labels.series[0], x: labels.x })
            }}</span>
            <!-- The series' total, from the data: Intl's compact form (2.5M), not the app's text. -->
            <span
              class="text-text text-3xl leading-tight font-semibold tabular-nums"
              translate="no"
              data-testid="charts.headline.total"
              >{{ total }}</span
            >
            <CommonBadge v-if="change" :tone="change.tone" data-testid="charts.headline.change">{{
              change.text
            }}</CommonBadge>
          </div>
          <ChartPlot
            v-if="state.show !== 'data'"
            class="min-h-0 flex-1"
            :spec="spec"
            :data="data"
            :labels="labels"
            :locale="locale"
            @excluded="(n: number) => (pieExcluded = n)"
            @drawn="(at: ChartDrawn) => (session.drawn.value = at)"
          />
        </template>
      </CommonCard>
      <CommonCard v-if="configOpen && source && spec" class="w-60 shrink-0 gap-0 overflow-auto py-0">
        <ChartConfig :session="session" />
      </CommonCard>
    </div>
  </div>
</template>
