<script setup lang="ts">
import { ChartArea, ChartColumn, ChartLine, ChartPie, ChartScatter, Plus, Trash2 } from '@lucide/vue';
import type { ChartSpec } from '@suite/contracts';
import type { ChartAggregate } from '@suite/sql-tools';
import {
  CommonButton,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonToggleGroup,
  CommonToggleGroupItem,
} from '@suite/ui-kit';
import { computed, useId, type Component } from 'vue';
import { useI18n } from 'vue-i18n';

import { visibleControls } from '#app/shared/controls';
import { useShell } from '#app/shell/use-shell';
import type { ChartSession } from '../composables/session';
import {
  allowedTypes,
  CHART_TYPES,
  seriesLimit,
  seriesOptions,
  xOptions,
  type ChartType,
} from '../model/fit';

// The chart's settings (WP 5.15 plan §2.6; UI-15, board NebCharts, at the right of the plot): its type, the x axis
// ("Along the bottom"), the series ("Height") and one aggregation for them all, Suggest, and "Save as an image…"
// (charts.exportPng). Each control has a label; a type the chart can't take is disabled and says why. Every change is a chart the
// result can draw (the core's own rules), and the session asks for its points 100 ms after the last one.
const props = defineProps<{ session: ChartSession }>();
const { t } = useI18n();
const id = useId();
const { spec, source } = props.session;
const shell = useShell();
const saveImage = (): void => void shell.commands.execute('charts.exportPng').catch(() => undefined);

const ICONS: Record<ChartType, Component> = {
  bar: ChartColumn,
  line: ChartLine,
  area: ChartArea,
  scatter: ChartScatter,
  pie: ChartPie,
};
const AGGREGATES: readonly ChartAggregate[] = ['none', 'sum', 'avg', 'count'];
/** A native select's value for the row number, which no column name can be (names are never empty). */
const ROW_NUMBER = '';

const columns = computed(() => source.value?.columns ?? []);
const chart = computed(() => spec.value as ChartSpec);
const aggregate = computed<ChartAggregate>(() => chart.value.series[0]?.aggregate ?? 'none');
const allowed = computed(() => allowedTypes(chart.value, columns.value));
const xChoices = computed(() => xOptions(chart.value.type, columns.value));
const seriesChoices = computed(() => seriesOptions(aggregate.value, columns.value));
// UI clarity: why Add series and Remove series are disabled, or null when they aren't.
const addBlocked = computed(() => {
  const limit = seriesLimit(chart.value.type);
  if (chart.value.series.length >= limit) return t('charts.config.addSeriesLimit', { n: limit }, limit);
  return seriesChoices.value.length === 0 ? t('charts.config.addSeriesNone') : null;
});
const removeBlocked = computed(() => (chart.value.series.length <= 1 ? t('charts.config.removeLast') : null));

const edit = (patch: Partial<ChartSpec>): void => props.session.setSpec({ ...chart.value, ...patch });

function setType(value: unknown): void {
  if (
    typeof value === 'string' &&
    (CHART_TYPES as readonly string[]).includes(value) &&
    allowed.value[value as ChartType]
  )
    edit({ type: value as ChartType });
}
function setX(value: unknown): void {
  if (typeof value === 'string') edit({ x: value === ROW_NUMBER ? null : value });
}
function setColumn(index: number, value: unknown): void {
  if (typeof value !== 'string') return;
  edit({ series: chart.value.series.map((s, i) => (i === index ? { ...s, column: value } : s)) });
}
function setAggregate(value: unknown): void {
  const next = AGGREGATES.find((a) => a === value);
  if (!next) return;
  // The series keep their columns where the new aggregation takes them.
  const choices = seriesOptions(next, columns.value);
  const kept = chart.value.series
    .filter((s) => choices.includes(s.column))
    .map((s) => ({ ...s, aggregate: next }));
  const first = choices[0];
  const series = kept.length > 0 ? kept : first === undefined ? [] : [{ column: first, aggregate: next }];
  if (series.length > 0) edit({ series });
}
function addSeries(): void {
  const used = new Set(chart.value.series.map((s) => s.column));
  const column = seriesChoices.value.find((c) => !used.has(c)) ?? seriesChoices.value[0];
  if (column !== undefined) edit({ series: [...chart.value.series, { column, aggregate: aggregate.value }] });
}
function removeSeries(index: number): void {
  if (chart.value.series.length > 1) edit({ series: chart.value.series.filter((_, i) => i !== index) });
}

// The selects' models.
const xModel = computed({ get: () => chart.value.x ?? ROW_NUMBER, set: setX });
const aggregateModel = computed({ get: () => aggregate.value, set: setAggregate });
const seriesModels = computed(() =>
  chart.value.series.map((_, i) =>
    computed({
      get: () => chart.value.series[i]?.column ?? '',
      set: (value: unknown) => setColumn(i, value),
    }),
  ),
);
</script>

<template>
  <section
    class="flex min-h-0 flex-col gap-4 overflow-y-auto p-3"
    :aria-label="t('charts.config.label')"
    data-testid="charts.config"
  >
    <div class="flex flex-col gap-1.5">
      <span :id="`${id}-type`" class="text-text-3 text-xs">{{ t('charts.type.label') }}</span>
      <CommonToggleGroup
        type="single"
        variant="outline"
        size="sm"
        :spacing="0"
        :model-value="chart.type"
        :aria-labelledby="`${id}-type`"
        data-testid="charts.config.type"
        @update:model-value="setType"
      >
        <CommonToggleGroupItem
          v-for="type in CHART_TYPES"
          :key="type"
          :value="type"
          :disabled="!allowed[type]"
          :title="allowed[type] ? t(`charts.type.${type}`) : t('charts.type.unavailable')"
          :aria-label="t(`charts.type.${type}`)"
          class="px-2"
          :data-testid="`charts.config.type.${type}`"
        >
          <component :is="ICONS[type]" class="size-3.5" aria-hidden="true" />
        </CommonToggleGroupItem>
      </CommonToggleGroup>
    </div>

    <div class="flex flex-col gap-1.5">
      <CommonLabel :for="`${id}-x`" class="text-text-3 text-xs font-normal">{{
        t('charts.config.x')
      }}</CommonLabel>
      <CommonNativeSelect :id="`${id}-x`" v-model="xModel" data-testid="charts.config.x">
        <CommonNativeSelectOption
          v-for="name in xChoices"
          :key="name ?? ROW_NUMBER"
          :value="name ?? ROW_NUMBER"
        >
          {{ name === null ? t('charts.config.rowNumber') : visibleControls(name) }}
        </CommonNativeSelectOption>
      </CommonNativeSelect>
    </div>

    <div class="flex flex-col gap-1.5">
      <CommonLabel :for="`${id}-aggregate`" class="text-text-3 text-xs font-normal">{{
        t('charts.config.aggregate')
      }}</CommonLabel>
      <CommonNativeSelect
        :id="`${id}-aggregate`"
        v-model="aggregateModel"
        data-testid="charts.config.aggregate"
      >
        <CommonNativeSelectOption v-for="a in AGGREGATES" :key="a" :value="a">
          {{ t(`charts.aggregate.${a}`) }}
        </CommonNativeSelectOption>
      </CommonNativeSelect>
    </div>

    <fieldset class="flex flex-col gap-1.5">
      <legend class="text-text-3 mb-1.5 text-xs">{{ t('charts.config.seriesHeading') }}</legend>
      <div v-for="(model, i) in seriesModels" :key="i" class="flex items-center gap-1">
        <CommonLabel :for="`${id}-series-${i}`" class="sr-only">{{
          t('charts.config.series', { n: i + 1 })
        }}</CommonLabel>
        <CommonNativeSelect
          :id="`${id}-series-${i}`"
          v-model="model.value"
          class="min-w-0 flex-1"
          :data-testid="`charts.config.series.${i}`"
        >
          <CommonNativeSelectOption v-for="name in seriesChoices" :key="name" :value="name">
            {{ visibleControls(name) }}
          </CommonNativeSelectOption>
        </CommonNativeSelect>
        <CommonButton
          variant="ghost"
          size="icon-sm"
          :disabled-reason="removeBlocked"
          :aria-label="t('charts.config.removeSeries', { n: i + 1 })"
          :title="removeBlocked ? undefined : t('charts.config.removeSeries', { n: i + 1 })"
          :data-testid="`charts.config.series.${i}.remove`"
          @click="removeSeries(i)"
        >
          <Trash2 class="size-3.5" />
        </CommonButton>
      </div>
      <CommonButton
        variant="outline"
        size="sm"
        class="self-start"
        :disabled-reason="addBlocked"
        data-testid="charts.config.addSeries"
        @click="addSeries"
      >
        <Plus class="size-3.5" />{{ t('charts.config.addSeries') }}
      </CommonButton>
      <p v-if="addBlocked" class="text-text-2 text-xs" data-testid="charts.config.addSeries.reason">
        {{ addBlocked }}
      </p>
    </fieldset>

    <CommonButton
      variant="outline"
      size="sm"
      class="self-start"
      :title="t('charts.config.suggestHelp')"
      data-testid="charts.config.suggest"
      @click="session.suggest()"
    >
      {{ t('charts.config.suggest') }}
    </CommonButton>

    <CommonButton
      variant="secondary"
      size="sm"
      class="self-start"
      :disabled-reason="session.status.value === 'ready' ? null : t('charts.toolbar.noChart')"
      data-testid="charts.config.saveImage"
      @click="saveImage"
    >
      {{ t('charts.config.saveImage') }}
    </CommonButton>
  </section>
</template>
