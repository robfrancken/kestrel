<script setup lang="ts">
import type { ChartSpec } from '@suite/contracts';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import type { Plot } from '../plot/layout';
import { dotsPath } from '../plot/marks';
import { OTHER_STYLE, SERIES_STYLES } from '../plot/styles';

// The legend (WP 5.15 plan §2.5): for two series or more, and for a pie's slices. Each item shows the series' mark as
// the plot draws it (colour, dash and marker), so identity never rests on colour alone. Text in text tokens.
const props = defineProps<{ plot: Plot; type: ChartSpec['type'] }>();
const { t } = useI18n();
const items = computed(() =>
  props.plot.legend.map((item) => {
    const style = item.style === 'other' ? null : SERIES_STYLES[item.style];
    return {
      ...item,
      stroke: style?.stroke ?? OTHER_STYLE.stroke,
      fill: style?.fill ?? OTHER_STYLE.fill,
      dash: style?.dash ?? OTHER_STYLE.dash,
      marker: style ? dotsPath(Float64Array.of(8, 6), style.symbol, 7) : '',
    };
  }),
);
const lined = computed(() => props.type === 'line' || props.type === 'area');
</script>

<template>
  <ul
    v-if="items.length > 0"
    class="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 pb-2 text-xs"
    :aria-label="t('charts.toolbar.label')"
    data-testid="charts.legend"
  >
    <li
      v-for="(item, i) in items"
      :key="i"
      class="text-text flex items-center gap-1.5"
      :data-testid="`charts.legend.item.${i}`"
    >
      <svg width="16" height="12" aria-hidden="true">
        <template v-if="lined">
          <line x1="0" y1="6" x2="16" y2="6" stroke-width="2" :class="item.stroke" :stroke-dasharray="item.dash || undefined" />
          <path :d="item.marker" :class="item.fill" />
        </template>
        <path v-else-if="type === 'scatter'" :d="item.marker" :class="item.fill" />
        <rect v-else x="2" y="1" width="10" height="10" rx="2" :class="item.fill" />
      </svg>
      <span>{{ item.label }}</span>
    </li>
  </ul>
</template>
