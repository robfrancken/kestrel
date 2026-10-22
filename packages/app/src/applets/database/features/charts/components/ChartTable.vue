<script setup lang="ts">
import type { ChartData } from '@suite/contracts';
import { useVirtualizer } from '@tanstack/vue-virtual';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { visibleControls } from '#app/shared/controls';
import { valueText } from '../plot/format';
import type { PlotInput } from '../plot/layout';
import { tableRows } from '../plot/positions';

// The chart's data as a table (WP 5.15 plan §2.6): the points the chart draws (aggregated or thinned as the notices
// say), x and one column per series, Other last. The full alternative to the plot for a screen reader, and what Copy
// data copies. Virtualized: a chart can have 50,000 points.
const props = defineProps<{ data: ChartData; labels: PlotInput['labels']; locale: string }>();
const { t } = useI18n();
const ROW_HEIGHT = 28;
const rows = computed(() => tableRows(props.data, props.labels, props.locale));
const scroller = shallowRef<HTMLElement | null>(null);
const virtualizer = useVirtualizer<HTMLElement, HTMLElement>(
  computed(() => ({
    count: rows.value.count,
    getScrollElement: () => scroller.value,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
    initialRect: { width: 600, height: 400 },
  })),
);
const visible = computed(() =>
  virtualizer.value.getVirtualItems().map((item) => ({ ...item, row: rows.value.row(item.index) })),
);
</script>

<template>
  <div
    ref="scroller"
    class="h-full overflow-auto"
    role="table"
    :aria-label="t('charts.table.label')"
    :aria-rowcount="rows.count + 1"
    data-testid="charts.table"
  >
    <div role="rowgroup" class="bg-background sticky top-0 z-10 border-b">
      <div role="row" aria-rowindex="1" class="flex h-7 items-center text-xs font-medium">
        <span role="columnheader" class="w-56 shrink-0 truncate px-3">{{ visibleControls(labels.x) }}</span>
        <span v-for="(name, i) in labels.series" :key="i" role="columnheader" class="w-40 shrink-0 truncate px-3 text-right">
          {{ visibleControls(name) }}
        </span>
      </div>
    </div>
    <div role="rowgroup" class="relative" :style="{ height: `${virtualizer.getTotalSize()}px` }">
      <div
        v-for="item in visible"
        :key="item.index"
        role="row"
        :aria-rowindex="item.index + 2"
        class="absolute inset-x-0 flex items-center border-b text-xs"
        :style="{ height: `${ROW_HEIGHT}px`, transform: `translateY(${item.start}px)` }"
        :data-testid="`charts.table.row.${item.index}`"
      >
        <span role="cell" class="w-56 shrink-0 truncate px-3">{{ item.row.label }}</span>
        <span
          v-for="(value, i) in item.row.values"
          :key="i"
          role="cell"
          class="w-40 shrink-0 truncate px-3 text-right font-mono tabular-nums"
        >
          {{ valueText(value, locale) }}
        </span>
      </div>
    </div>
  </div>
</template>
