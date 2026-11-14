<script setup lang="ts">
import type { ChartData, ChartSpec } from '@suite/contracts';
import { computed, markRaw, nextTick, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { createCursor } from '../composables/cursor';
import type { ChartDrawn } from '../composables/session';
import { percentText } from '../plot/format';
import { nearestPosition } from '../plot/hit';
import { layoutPlot, type Plot, type PlotInput } from '../plot/layout';
import { OTHER_STYLE, SERIES_STYLES } from '../plot/styles';
import ChartCursor from './ChartCursor.vue';
import ChartLegend from './ChartLegend.vue';

// The plot (WP 5.15 plan §2.5, §2.6): the layout drawn as SVG, text by interpolation only, colours from the theme's
// tokens. One tab stop, a WAI-ARIA application with a cursor: ← → Home End PageUp PageDown move along x, ↑ ↓ change
// series, Escape hides the tooltip; a polite live region says where the cursor is. The pointer moves the same cursor.
const props = defineProps<{
  spec: ChartSpec;
  data: ChartData;
  labels: PlotInput['labels'];
  locale: string;
}>();
const emit = defineEmits<{ excluded: [n: number]; drawn: [at: ChartDrawn] }>();
const { t, locale: language } = useI18n();
const styleOf = (style: number | 'other') =>
  style === 'other' ? OTHER_STYLE : (SERIES_STYLES[style] ?? OTHER_STYLE);

const box = shallowRef<HTMLElement | null>(null);
const size = shallowRef({ width: 600, height: 300 });
let observer: ResizeObserver | null = null;
let frame = 0;

function measure(): void {
  const el = box.value;
  if (!el) return;
  const [width, height] = [el.clientWidth, el.clientHeight];
  if (width > 0 && height > 0 && (width !== size.value.width || height !== size.value.height))
    size.value = { width, height };
}

onMounted(() => {
  measure();
  if (typeof ResizeObserver !== 'undefined' && box.value) {
    observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(box.value);
  }
});
onBeforeUnmount(() => {
  observer?.disconnect();
  cancelAnimationFrame(frame);
});

const legendHeight = computed(() => (props.spec.series.length >= 2 || props.spec.type === 'pie' ? 28 : 0));
const plot = computed<Plot>(() =>
  markRaw(
    layoutPlot({
      spec: props.spec,
      data: props.data,
      labels: props.labels,
      size: { width: size.value.width, height: Math.max(120, size.value.height - legendHeight.value) },
      locale: props.locale,
    }),
  ),
);
watch(
  plot,
  (current) => {
    emit('excluded', current.excluded);
    emit('drawn', { size: { width: current.width, height: current.height }, locale: props.locale });
    // The first paint with these points, for the perf spec.
    void nextTick(() => requestAnimationFrame(() => performance.mark('charts.ready')));
  },
  { immediate: true },
);

// The cursor's state: refs in a plain object, which the template passes on without reading, so moving the cursor
// re-renders only ChartCursor.
const cursor = createCursor();
const announced = shallowRef('');
// What the live region said is in the language it was said in: a language switch clears it (WP 5.22).
watch(language, () => {
  announced.value = '';
});
watch(plot, () => {
  cursor.at.value = null;
  cursor.visible.value = false;
});

const count = computed(() => plot.value.positionXs.length);
const ariaLabel = computed(() => {
  const series = props.labels.series.join(', ');
  return props.spec.type === 'pie'
    ? t('charts.plot.pieLabel', { series, x: props.labels.x, n: count.value }, count.value)
    : t(
        'charts.plot.label',
        { type: t(`charts.type.${props.spec.type}`), series, x: props.labels.x, n: count.value },
        count.value,
      );
});

function moveTo(index: number): void {
  if (count.value === 0) return;
  cursor.at.value = Math.min(count.value - 1, Math.max(0, index));
  cursor.visible.value = true;
  cursor.spoken.value += 1;
}

function onKey(event: KeyboardEvent): void {
  const at = cursor.at.value;
  const last = count.value - 1;
  const step: Record<string, number | undefined> = {
    ArrowRight: at === null ? 0 : at + 1,
    ArrowLeft: at === null ? last : at - 1,
    Home: 0,
    End: last,
    PageDown: at === null ? 0 : at + 10,
    PageUp: at === null ? 0 : at - 10,
  };
  const target = step[event.key];
  if (target !== undefined) {
    event.preventDefault();
    moveTo(target);
    return;
  }
  if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && props.spec.series.length > 1) {
    event.preventDefault();
    const n = props.spec.series.length;
    cursor.series.value = (cursor.series.value + (event.key === 'ArrowDown' ? 1 : n - 1)) % n;
    if (at !== null) cursor.spoken.value += 1;
    return;
  }
  if (event.key === 'Escape' && cursor.visible.value) {
    event.preventDefault();
    event.stopPropagation();
    cursor.visible.value = false;
  }
}

// The plot's box, read once when the pointer comes in: a pointer move reads no layout (spec 03 §12).
let rect: DOMRect | null = null;
const forgetRect = (): void => void (rect = null);
watch(size, forgetRect);

function onPointer(event: PointerEvent): void {
  rect ??= (event.currentTarget as SVGSVGElement).getBoundingClientRect();
  const found = nearestPosition(plot.value, event.clientX - rect.left, event.clientY - rect.top);
  cursor.visible.value = found !== null;
  if (found !== null) cursor.at.value = found;
}
</script>

<template>
  <div ref="box" class="relative flex h-full min-h-0 flex-col">
    <ChartLegend :plot="plot" :type="spec.type" />
    <div class="relative shrink-0">
      <svg
        :width="plot.width"
        :height="plot.height"
        class="focus-visible:ring-ring block shrink-0 rounded-sm outline-none will-change-transform focus-visible:ring-2"
        role="application"
        :aria-roledescription="t('charts.plot.roleDescription')"
        :aria-label="ariaLabel"
        tabindex="0"
        data-testid="charts.plot"
        :data-type="spec.type"
        @keydown="onKey"
        @pointermove="onPointer"
        @pointerenter="forgetRect"
        @pointerleave="cursor.visible.value = false"
      >
        <g aria-hidden="true">
          <template v-if="plot.yAxis">
            <line
              v-for="tick in plot.yAxis.ticks"
              :key="`y${tick.at}`"
              :x1="plot.frame.x"
              :x2="plot.frame.x + plot.frame.width"
              :y1="tick.at"
              :y2="tick.at"
              class="stroke-line-faint"
            />
            <text
              v-for="tick in plot.yAxis.ticks"
              :key="`yl${tick.at}`"
              :x="plot.frame.x - 6"
              :y="tick.at"
              text-anchor="end"
              dominant-baseline="middle"
              class="fill-text-2 font-mono text-xs"
              translate="no"
            >
              {{ tick.label }}
            </text>
          </template>
          <template v-if="plot.xAxis">
            <line
              :x1="plot.frame.x"
              :x2="plot.frame.x + plot.frame.width"
              :y1="plot.baseline ?? plot.frame.y + plot.frame.height"
              :y2="plot.baseline ?? plot.frame.y + plot.frame.height"
              class="stroke-line"
            />
            <text
              v-for="(tick, i) in plot.xAxis.ticks"
              :key="`x${i}`"
              :x="tick.at"
              :y="plot.frame.y + plot.frame.height + 16"
              text-anchor="middle"
              class="fill-text-2 font-mono text-xs"
              translate="no"
            >
              {{ tick.label }}
            </text>
            <text
              :x="plot.frame.x + plot.frame.width / 2"
              :y="plot.height - 4"
              text-anchor="middle"
              class="fill-text-2 text-xs"
              :translate="spec.x === null ? undefined : 'no'"
            >
              {{ plot.xAxis.title }}
            </text>
          </template>
        </g>

        <g
          v-for="(series, i) in plot.series"
          :key="`s${i}`"
          aria-hidden="true"
          :data-testid="`charts.plot.series.${i}`"
        >
          <path v-if="series.area" :d="series.area" :class="styleOf(series.style).fill" fill-opacity="0.2" />
          <path v-if="series.bars" :d="series.bars" :class="styleOf(series.style).fill" />
          <path
            v-if="series.line"
            :d="series.line"
            fill="none"
            stroke-width="2"
            stroke-linejoin="round"
            :stroke-dasharray="styleOf(series.style).dash || undefined"
            :class="styleOf(series.style).stroke"
          />
          <path
            v-if="series.dots"
            :d="series.dots"
            :fill-opacity="spec.type === 'scatter' ? 0.7 : 1"
            :class="styleOf(series.style).fill"
          />
        </g>

        <g v-if="plot.slices.length > 0" aria-hidden="true">
          <path
            v-for="(slice, k) in plot.slices"
            :key="`p${k}`"
            :d="slice.path"
            stroke-width="2"
            :class="[styleOf(slice.style).fill, 'stroke-background']"
            :data-testid="`charts.plot.slice.${k}`"
          />
          <text
            v-for="(slice, k) in plot.slices"
            :key="`pl${k}`"
            :x="slice.labelAt.x"
            :y="slice.labelAt.y"
            :text-anchor="slice.labelAt.anchor"
            dominant-baseline="middle"
            class="fill-text text-xs"
          >
            {{ slice.label }}
            <tspan class="fill-text-2 font-mono">{{ percentText(slice.share, locale) }}</tspan>
          </text>
        </g>

        <g aria-hidden="true">
          <text
            v-for="(label, i) in plot.directLabels"
            :key="`d${i}`"
            :x="label.x"
            :y="label.y"
            dominant-baseline="middle"
            class="fill-text text-xs"
          >
            {{ label.label }}
          </text>
        </g>
      </svg>
      <ChartCursor
        v-model:announced="announced"
        :plot="plot"
        :spec="spec"
        :labels="labels"
        :locale="locale"
        :cursor="cursor"
      />
    </div>

    <p class="sr-only" role="status" aria-live="polite" data-testid="charts.plot.announce">{{ announced }}</p>
  </div>
</template>
