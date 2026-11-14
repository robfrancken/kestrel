<script setup lang="ts">
import type { MonitorGapReason } from '@suite/contracts';
import { computed, useId } from 'vue';
import { useI18n } from 'vue-i18n';

// One measure over time on a server's Health tab (monitor applet design §5.3; board PulsarHealth): a grey line, or
// bars (5xx responses), grey with a spike (twice the usual or more) in red, on a scale from zero to a round number. A
// gap is a hatched break named by its reason ("{brand} was closed", "Unreachable"), never interpolated (MON-4): the
// line stops on either side. Decoration for sight; the numbers are in the table behind Show as table.
const props = defineProps<{
  label: string;
  /** The latest value, as words ("23%"). */
  value: string;
  points: readonly { at: number; value: number }[];
  gaps: readonly { from: number; to: number; reason: MonitorGapReason }[];
  from: number;
  to: number;
  /** The bucket width, in ms: two points further apart than this break the line. */
  step: number;
  /** The highest the scale may go (100 for a percentage); the data's own maximum, rounded up, decides below it. */
  max?: number;
  bars?: boolean;
  /** Formats a tick on the scale. */
  tick?: (value: number) => string;
}>();
const { t } = useI18n();
const hatch = `hatch-${useId()}`;

const W = 300;
const H = 90;
/** The top of the scale: the first of 1, 2, 5 × 10ⁿ above the highest value, within `max`. */
const top = computed(() => {
  const highest = Math.max(0, ...props.points.map((p) => p.value));
  if (highest === 0) return props.max ?? 1;
  const magnitude = 10 ** Math.floor(Math.log10(highest));
  const nice =
    [1, 2, 5, 10].map((step) => step * magnitude).find((value) => value >= highest) ?? 10 * magnitude;
  return props.max === undefined ? nice : Math.min(nice, props.max);
});
/** A bar twice the usual (the median) or more is a spike: red. A steady trickle stays grey. */
const usual = computed(() => {
  const sorted = props.points.map((p) => p.value).sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
});
const x = (at: number): number => ((at - props.from) / Math.max(1, props.to - props.from)) * W;
const y = (value: number): number => H - (Math.min(value, top.value) / top.value) * H;

/** The line as runs of points, broken where points are further apart than a bucket (a gap, a missing check). */
const runs = computed(() => {
  const out: string[] = [];
  let run: string[] = [];
  let last: number | null = null;
  for (const point of props.points) {
    if (last !== null && point.at - last > props.step * 1.5) {
      if (run.length > 0) out.push(run.join(' '));
      run = [];
    }
    run.push(`${x(point.at).toFixed(1)},${y(point.value).toFixed(1)}`);
    last = point.at;
  }
  if (run.length > 0) out.push(run.join(' '));
  return out;
});
const gapBoxes = computed(() =>
  props.gaps.map((gap) => ({
    x: x(gap.from),
    width: Math.max(2, x(gap.to) - x(gap.from)),
    label:
      gap.reason === 'notChecked' ? t('monitor.health.gap.notChecked') : t('monitor.health.gap.unreachable'),
  })),
);
const ticks = computed(() =>
  [top.value, top.value / 2].map((v) => ({ y: y(v), text: props.tick ? props.tick(v) : String(v) })),
);
const TIME = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const DAY = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const times = computed(() => {
  const span = props.to - props.from;
  const format = span > 2 * 86_400_000 ? DAY : TIME;
  return [0, 0.25, 0.5, 0.75].map((share) => format.format(new Date(props.from + share * span)));
});
</script>

<template>
  <figure class="m-0 flex min-w-0 flex-col gap-1.5">
    <figcaption class="flex items-baseline justify-between gap-2 text-sm">
      <span class="text-text-2">{{ label }}</span>
      <span class="text-text font-semibold tabular-nums">{{ value }}</span>
    </figcaption>
    <div class="relative">
      <svg
        :viewBox="`0 0 ${W} ${H}`"
        preserveAspectRatio="none"
        class="text-text-2 h-[90px] w-full overflow-visible"
        aria-hidden="true"
      >
        <defs>
          <pattern
            :id="hatch"
            width="6"
            height="6"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <line x1="0" y1="0" x2="0" y2="6" stroke="var(--border)" stroke-width="2" />
          </pattern>
        </defs>
        <line
          v-for="tickLine in ticks"
          :key="tickLine.y"
          x1="0"
          :x2="W"
          :y1="tickLine.y"
          :y2="tickLine.y"
          stroke="var(--line-faint)"
          vector-effect="non-scaling-stroke"
        />
        <rect
          v-for="(gap, i) in gapBoxes"
          :key="i"
          :x="gap.x"
          y="0"
          :width="gap.width"
          :height="H"
          :fill="`url(#${hatch})`"
        />
        <template v-if="bars">
          <rect
            v-for="point in points"
            :key="point.at"
            :x="x(point.at) - 1.5"
            :y="y(point.value)"
            width="3"
            :height="H - y(point.value)"
            :class="
              point.value <= 0
                ? 'fill-transparent'
                : point.value >= Math.max(1, usual * 2)
                  ? 'fill-danger'
                  : 'fill-text-3'
            "
          />
        </template>
        <polyline
          v-for="(run, i) in bars ? [] : runs"
          :key="i"
          :points="run"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linejoin="round"
          vector-effect="non-scaling-stroke"
        />
      </svg>
      <span
        v-for="(gap, i) in gapBoxes"
        :key="i"
        class="bg-background text-text-3 absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded px-1 text-center text-[11px] leading-tight dark:bg-card"
        :style="{ left: `${((gap.x + gap.width / 2) / W) * 100}%`, maxWidth: `${(gap.width / W) * 100}%` }"
        >{{ gap.label }}</span
      >
      <span
        v-for="tickLabel in ticks"
        :key="tickLabel.text"
        class="text-text-3 absolute right-0 text-[11px] leading-none tabular-nums"
        :style="{ top: `${(tickLabel.y / H) * 100}%` }"
        aria-hidden="true"
        >{{ tickLabel.text }}</span
      >
    </div>
    <div class="text-text-3 flex justify-between text-[11px] tabular-nums" aria-hidden="true">
      <span v-for="time in times" :key="time">{{ time }}</span>
      <span>{{ t('monitor.health.now') }}</span>
    </div>
  </figure>
</template>
