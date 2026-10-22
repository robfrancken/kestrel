<script setup lang="ts">
import type { ChartSpec } from '@suite/contracts';
import { computed, onBeforeUnmount, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import type { CursorState } from '../composables/cursor';
import { valueText } from '../plot/format';
import type { Plot, PlotInput } from '../plot/layout';
import { OTHER_STYLE, SERIES_STYLES } from '../plot/styles';

// The plot's cursor (WP 5.15 plan §2.5): the crosshair and the points under it, the tooltip, and the live region. It
// lives on a layer of its own over the plot, and the cursor's state comes as refs in a plain object, so moving it
// re-renders and repaints only this, never the plot's paths.

const props = defineProps<{
  plot: Plot;
  spec: ChartSpec;
  labels: PlotInput['labels'];
  locale: string;
  cursor: CursorState;
}>();
const { t } = useI18n();
const styleOf = (style: number | 'other') => (style === 'other' ? OTHER_STYLE : (SERIES_STYLES[style] ?? OTHER_STYLE));

const position = computed(() => {
  const at = props.cursor.at.value;
  return at === null ? null : props.plot.position(at);
});
const shown = computed(() => props.cursor.visible.value && position.value !== null);
const lined = computed(() => props.spec.type === 'line' || props.spec.type === 'area');

/** What the cursor's position says, read out and in the tooltip. */
const lines = computed(() =>
  (position.value?.values ?? []).map((value, i) => ({
    series: props.spec.type === 'pie' ? props.labels.series[0] : props.labels.series[i],
    style: i,
    swatch: styleOf(
      props.spec.type === 'pie' ? (props.plot.slices[props.cursor.at.value ?? -1]?.style ?? 'other') : i,
    ).swatch,
    value,
    text: value === null ? '' : valueText(value, props.locale),
  })),
);

const tooltipAt = computed(() => {
  const p = position.value;
  if (!p) return null;
  const y = Math.min(...p.ys.filter((v): v is number => v !== null), props.plot.frame.y + props.plot.frame.height);
  const left = Math.min(Math.max(8, p.x + 12), props.plot.width - 220);
  // Moved by transform, on a layer of its own: no layout, and nothing under it repaints.
  return { transform: `translate3d(${left}px, ${Math.max(4, y - 12)}px, 0)` };
});

// The live region: one message per 150 ms at most, the latest.
const announced = defineModel<string>('announced', { default: '' });
let timer: ReturnType<typeof setTimeout> | null = null;
let last = 0;
watch([props.cursor.spoken], () => {
  const p = position.value;
  if (!p) return;
  const values = lines.value
    .map((l) =>
      l.value === null
        ? t('charts.plot.noValue', { series: l.series })
        : t('charts.plot.value', { series: l.series, value: l.text }),
    )
    .join(', ');
  const text = t('charts.plot.announce', { x: p.label, values });
  if (timer !== null) clearTimeout(timer);
  timer = setTimeout(
    () => {
      announced.value = text;
      last = Date.now();
    },
    Math.max(0, 150 - (Date.now() - last)),
  );
});
onBeforeUnmount(() => {
  if (timer !== null) clearTimeout(timer);
});
</script>

<template>
  <svg
    v-if="shown && position"
    :width="plot.width"
    :height="plot.height"
    class="pointer-events-none absolute inset-0 will-change-transform"
    aria-hidden="true"
    data-testid="charts.plot.cursor"
  >
    <line
      v-if="lined"
      :x1="position.x"
      :x2="position.x"
      :y1="plot.frame.y"
      :y2="plot.frame.y + plot.frame.height"
      class="stroke-line-strong"
    />
    <template v-for="(y, i) in position.ys" :key="i">
      <circle
        v-if="y !== null && spec.type !== 'pie'"
        :cx="position.x"
        :cy="y"
        :r="i === cursor.series.value ? 5 : 3.5"
        :class="[styleOf(i).fill, 'stroke-background']"
        stroke-width="2"
      />
    </template>
  </svg>
  <div
    v-if="shown && position && tooltipAt"
    class="bg-popover text-popover-foreground border-line pointer-events-none absolute top-0 left-0 z-10 min-w-36 rounded-md border px-2.5 py-1.5 text-xs shadow-md will-change-transform"
    :style="tooltipAt"
    data-testid="charts.plot.tooltip"
  >
    <p class="mb-1 font-medium">{{ position.label }}</p>
    <p
      v-for="line in lines"
      :key="line.style"
      class="flex items-center gap-2"
      :class="{ 'font-medium': line.style === cursor.series.value }"
    >
      <span class="size-2 shrink-0 rounded-full" :class="line.swatch" />
      <span class="text-text-2 flex-1">{{ line.series }}</span>
      <span class="font-mono tabular-nums">{{ line.text }}</span>
    </p>
  </div>
</template>
