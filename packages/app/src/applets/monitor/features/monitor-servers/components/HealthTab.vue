<script setup lang="ts">
import type { MonitorMetric, MonitorSeries, MonitorServerDetail } from '@suite/contracts';
import {
  CommonButton,
  CommonCard,
  CommonChip,
  CommonSegmented,
  CommonSparkline,
  CommonStatTile,
} from '@suite/ui-kit';
import { computed, onUnmounted, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { bytes, decimal, percent } from '#app/applets/monitor/shared/look';
import HistoryChart from './HistoryChart.vue';

// A server's Health tab (monitor applet design §5.3; board PulsarHealth): four stat tiles (CPU with steal when it
// matters, memory of the total, the fullest disk, load per core), each with an hour's sparkline that live samples
// extend; the History card with its range and small charts, one measure each, gaps as breaks; disks, the top
// processes (names only) and the facts as chips. Every chart has a table behind Show as table.
const props = defineProps<{ server: MonitorServerDetail }>();
const { t } = useI18n();
const ctx = useShell();

type Range = '1h' | '24h' | '7d' | '30d';
const RANGES: Record<Range, number> = {
  '1h': 3_600_000,
  '24h': 86_400_000,
  '7d': 7 * 86_400_000,
  '30d': 30 * 86_400_000,
};
const range = shallowRef<Range>('24h');
const table = shallowRef(false);

const recent = shallowRef<MonitorSeries | null>(null);
const history = shallowRef<MonitorSeries | null>(null);
const STEP: Record<MonitorSeries['tier'], number> = {
  raw: 60_000,
  '5m': 300_000,
  '1h': 3_600_000,
  '1d': 86_400_000,
};

const HISTORY: MonitorMetric[] = [
  'cpu.busy',
  'mem.used',
  'load.1',
  'http.requests',
  'http.5xx',
  'net.rx',
  'net.tx',
];
const TILES: MonitorMetric[] = ['cpu.busy', 'cpu.steal', 'mem.used', 'disk.used', 'load.1'];

async function read(): Promise<void> {
  const to = Date.now();
  const serverId = props.server.serverId;
  const [hour, span] = await Promise.all([
    ctx.core.monitor.health.series({
      serverId,
      metrics: TILES,
      from: iso(to - RANGES['1h']),
      to: iso(to),
      maxPoints: 60,
    }),
    ctx.core.monitor.health.series({
      serverId,
      metrics: HISTORY,
      from: iso(to - RANGES[range.value]),
      to: iso(to),
      maxPoints: 300,
    }),
  ]).catch(() => [null, null] as const);
  recent.value = hour;
  history.value = span;
}
const iso = (ms: number): string => new Date(ms).toISOString();
watch([() => props.server.serverId, range], () => void read(), { immediate: true });

// Live samples (the window focuses the server) extend the tiles' hour.
const live = shallowRef<{ at: number; values: Map<string, number> }[]>([]);
onUnmounted(
  ctx.core.on('monitor.health.sample', ({ serverId, at, values }) => {
    if (serverId !== props.server.serverId) return;
    const sample = {
      at: Date.parse(at),
      values: new Map(values.map((v) => [`${v.metric}|${v.series ?? ''}`, v.value])),
    };
    live.value = [...live.value, sample].slice(-60);
  }),
);

const fullest = computed(
  () =>
    [...props.server.disks].sort((a, b) => b.usedBytes / b.sizeBytes - a.usedBytes / a.sizeBytes)[0] ?? null,
);
const cores = computed(() => Math.max(1, props.server.facts.cores));

/** A metric's hour for its tile: the stored points, then the live samples after them. */
function hourOf(metric: MonitorMetric, series: string | null = null, scale = 1): number[] {
  const stored = recent.value?.series.find((s) => s.metric === metric && s.series === series)?.points ?? [];
  const last = stored.length > 0 ? Date.parse(stored[stored.length - 1]!.at) : 0;
  const after = live.value.filter((s) => s.at > last).map((s) => s.values.get(`${metric}|${series ?? ''}`));
  return [...stored.map((p) => p.avg), ...after.filter((v): v is number => v !== undefined)].map(
    (v) => v / scale,
  );
}
const latestOf = (values: number[]): number | null =>
  values.length === 0 ? null : values[values.length - 1]!;

const tiles = computed(() => {
  const cpu = hourOf('cpu.busy');
  const steal = latestOf(hourOf('cpu.steal'));
  const mem = hourOf('mem.used');
  const disk = fullest.value ? hourOf('disk.used', fullest.value.mount) : [];
  const load = hourOf('load.1', null, cores.value);
  const memPct = latestOf(mem) ?? props.server.latest.memPct;
  return [
    {
      id: 'cpu.busy',
      value: percent(latestOf(cpu) ?? props.server.latest.cpuPct),
      label:
        steal !== null && steal > 5
          ? t('monitor.health.tile.cpuSteal', { cores: cores.value, steal: percent(steal) })
          : t('monitor.health.tile.cpu', { cores: cores.value }, cores.value),
      trend: cpu,
    },
    {
      id: 'mem.used',
      value: percent(memPct),
      label: t('monitor.health.tile.memory', {
        used: bytes(((memPct ?? 0) / 100) * props.server.facts.memoryBytes),
        total: bytes(props.server.facts.memoryBytes),
      }),
      trend: mem,
    },
    {
      id: 'disk.used',
      value: percent(latestOf(disk) ?? props.server.latest.diskPctMax),
      label: fullest.value
        ? t('monitor.health.tile.disk', {
            mount: fullest.value.mount,
            free: bytes(fullest.value.sizeBytes - fullest.value.usedBytes),
          })
        : t('monitor.health.tile.diskNone'),
      trend: disk,
    },
    {
      id: 'load.1',
      value: decimal(
        latestOf(load) ??
          (props.server.latest.load1 === null ? null : props.server.latest.load1 / cores.value),
      ),
      label: t('monitor.health.tile.load'),
      trend: load,
    },
  ];
});

/** A chart's points, scaled: `per` turns a per-minute rate into a per-hour one, `sum` adds two metrics' series. */
function pointsOf(metrics: MonitorMetric[], scale = 1) {
  const all = history.value?.series.filter((s) => metrics.includes(s.metric)) ?? [];
  const byTime = new Map<number, number>();
  for (const s of all)
    for (const p of s.points)
      byTime.set(Date.parse(p.at), (byTime.get(Date.parse(p.at)) ?? 0) + p.avg * scale);
  return [...byTime].sort((a, b) => a[0] - b[0]).map(([at, value]) => ({ at, value }));
}
const MBIT = 8 / 1_000_000;
const charts = computed(() => {
  const span = history.value;
  if (!span) return [];
  const list = [
    {
      id: 'cpu.busy',
      label: t('monitor.health.chart.cpu'),
      points: pointsOf(['cpu.busy']),
      max: 100,
      format: (v: number) => percent(v),
    },
    {
      id: 'mem.used',
      label: t('monitor.health.chart.memory'),
      points: pointsOf(['mem.used']),
      max: 100,
      format: (v: number) => percent(v),
    },
    {
      id: 'load.1',
      label: t('monitor.health.chart.load'),
      points: pointsOf(['load.1'], 1 / cores.value),
      format: (v: number) => decimal(v),
    },
    {
      id: 'http.requests',
      label: t('monitor.health.chart.requests'),
      points: pointsOf(['http.requests']),
      format: (v: number) => String(Math.round(v)),
    },
    {
      id: 'http.5xx',
      label: t('monitor.health.chart.errors5xx'),
      points: pointsOf(['http.5xx'], 60),
      bars: true,
      format: (v: number) => String(Math.round(v)),
    },
    {
      id: 'net',
      label: t('monitor.health.chart.network'),
      points: pointsOf(['net.rx', 'net.tx'], MBIT),
      format: (v: number) => t('monitor.health.mbit', { value: decimal(v) }),
    },
  ];
  // Requests and 5xx only where an access log is read.
  return list.filter((chart) => chart.points.length > 0 || !chart.id.startsWith('http.'));
});
const gaps = computed(() =>
  (history.value?.gaps ?? []).map((gap) => ({
    from: Date.parse(gap.from),
    to: Date.parse(gap.to),
    reason: gap.reason,
  })),
);
const bounds = computed(() => ({
  from: history.value ? Date.parse(history.value.from) : 0,
  to: history.value ? Date.parse(history.value.to) : 0,
  step: history.value ? STEP[history.value.tier] : 60_000,
}));
const TIME = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });
</script>

<template>
  <div class="flex flex-col gap-4" data-testid="monitor.health">
    <div class="grid grid-cols-2 gap-3 @3xl:grid-cols-4">
      <CommonStatTile
        v-for="tile in tiles"
        :key="tile.id"
        :value="tile.value"
        :label="tile.label"
        :data-testid="`monitor.health.tile.${tile.id}`"
      >
        <CommonSparkline v-if="tile.trend.length > 1" :values="tile.trend" :width="84" :height="24" />
      </CommonStatTile>
    </div>

    <CommonCard role="region" class="flex flex-col gap-4 p-5" :aria-label="t('monitor.health.history')">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 class="text-text m-0 text-sm font-semibold">{{ t('monitor.health.history') }}</h2>
        <div class="flex items-center gap-2">
          <CommonButton
            variant="ghost"
            size="sm"
            :aria-pressed="table"
            data-testid="monitor.health.showTable"
            @click="table = !table"
            >{{ t(table ? 'monitor.health.showCharts' : 'monitor.health.showTable') }}</CommonButton
          >
          <CommonSegmented
            :model-value="range"
            :options="
              (['1h', '24h', '7d', '30d'] as const).map((value) => ({
                value,
                label: t(`monitor.health.range.${value}`),
              }))
            "
            :aria-label="t('monitor.health.rangeLabel')"
            data-testid="monitor.health.range"
            @update:model-value="(value) => (range = value as Range)"
          />
        </div>
      </div>
      <div v-if="!table" class="grid gap-x-6 gap-y-5 @2xl:grid-cols-2 @4xl:grid-cols-3">
        <div v-for="chart in charts" :key="chart.id" :data-testid="`monitor.health.chart.${chart.id}`">
          <HistoryChart
            :label="chart.label"
            :value="
              chart.points.length > 0 ? chart.format(chart.points[chart.points.length - 1]!.value) : '—'
            "
            :points="chart.points"
            :gaps="gaps"
            :from="bounds.from"
            :to="bounds.to"
            :step="bounds.step"
            :max="chart.max"
            :bars="chart.bars"
            :tick="chart.format"
          />
        </div>
      </div>
      <div v-else class="flex flex-col gap-5" data-testid="monitor.health.table">
        <table v-for="chart in charts" :key="chart.id" class="w-full text-sm">
          <caption class="text-text-2 pb-1 text-left">
            {{
              chart.label
            }}
          </caption>
          <thead>
            <tr class="text-text-3 text-left text-xs">
              <th scope="col" class="font-medium">{{ t('monitor.health.time') }}</th>
              <th scope="col" class="text-right font-medium">{{ t('monitor.health.value') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="point in chart.points.slice(-24)" :key="point.at" class="border-line-faint border-t">
              <td class="py-1 tabular-nums">{{ TIME.format(new Date(point.at)) }}</td>
              <td class="py-1 text-right tabular-nums">{{ chart.format(point.value) }}</td>
            </tr>
          </tbody>
        </table>
        <p v-if="gaps.length > 0" class="text-text-3 m-0 text-xs">
          {{ t('monitor.health.gapsInTable', { count: gaps.length }, gaps.length) }}
        </p>
      </div>
    </CommonCard>

    <div class="grid gap-4 @3xl:grid-cols-2">
      <CommonCard role="region" class="gap-0 p-5" :aria-label="t('monitor.health.disks')">
        <h2 class="text-text m-0 mb-3 text-sm font-semibold">
          {{ t('monitor.health.disks')
          }}<span class="text-text-3 ml-1.5 font-normal">{{ server.disks.length }}</span>
        </h2>
        <ul role="list" class="m-0 flex list-none flex-col gap-3 p-0">
          <li
            v-for="(disk, n) in server.disks"
            :key="disk.mount"
            :data-testid="`monitor.health.disk.${n}`"
            class="flex flex-col gap-1.5"
          >
            <div class="flex items-baseline justify-between gap-2 text-sm">
              <span class="text-text font-mono" translate="no">{{ disk.mount }}</span>
              <span class="text-text-2 tabular-nums">{{
                percent((disk.usedBytes / Math.max(1, disk.sizeBytes)) * 100)
              }}</span>
            </div>
            <div class="bg-neutral-soft h-1.5 overflow-hidden rounded-full" aria-hidden="true">
              <div
                class="h-full rounded-full"
                :class="disk.usedBytes / disk.sizeBytes >= 0.9 ? 'bg-danger' : 'bg-text-3'"
                :style="{ width: `${Math.min(100, (disk.usedBytes / Math.max(1, disk.sizeBytes)) * 100)}%` }"
              />
            </div>
            <span class="text-text-3 text-xs">{{
              t('monitor.health.diskLine', {
                free: bytes(disk.sizeBytes - disk.usedBytes),
                inodes: percent(disk.inodesPct),
              })
            }}</span>
          </li>
        </ul>
      </CommonCard>
      <CommonCard role="region" class="gap-0 p-5" :aria-label="t('monitor.health.processes')">
        <h2 class="text-text m-0 mb-3 text-sm font-semibold">{{ t('monitor.health.processes') }}</h2>
        <table class="w-full text-sm">
          <thead>
            <tr class="text-text-3 text-left text-xs">
              <th scope="col" class="font-medium">{{ t('monitor.health.process') }}</th>
              <th scope="col" class="text-right font-medium">{{ t('monitor.health.cpu') }}</th>
              <th scope="col" class="text-right font-medium">{{ t('monitor.health.memory') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="process in server.topProcesses" :key="process.name" class="border-line-faint border-t">
              <td class="text-text py-1.5 font-mono" translate="no">{{ process.name }}</td>
              <td class="py-1.5 text-right tabular-nums">{{ percent(process.cpuPct) }}</td>
              <td class="py-1.5 text-right tabular-nums">
                {{ bytes((process.memPct / 100) * server.facts.memoryBytes) }}
              </td>
            </tr>
          </tbody>
        </table>
      </CommonCard>
    </div>

    <div class="flex flex-wrap gap-1.5" data-testid="monitor.health.facts">
      <CommonChip v-if="server.kernel" mono>{{
        t('monitor.health.fact.kernel', { kernel: server.kernel })
      }}</CommonChip>
      <CommonChip>{{
        t('monitor.health.fact.cores', { count: server.facts.cores }, server.facts.cores)
      }}</CommonChip>
      <CommonChip>{{
        t('monitor.health.fact.memory', { memory: bytes(server.facts.memoryBytes) })
      }}</CommonChip>
      <CommonChip v-if="server.facts.virtualization">{{
        server.facts.virtualization.toUpperCase()
      }}</CommonChip>
      <CommonChip v-if="server.facts.timeSynced !== null">{{
        t(server.facts.timeSynced ? 'monitor.health.fact.inSync' : 'monitor.health.fact.notInSync')
      }}</CommonChip>
    </div>
  </div>
</template>
