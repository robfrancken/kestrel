<script setup lang="ts">
import { Check, MoreHorizontal, RotateCcw } from '@lucide/vue';
import type {
  MonitorErrorGroup,
  MonitorErrorGroupSummary,
  MonitorErrorSort,
  MonitorErrorStatus,
  MonitorServerDetail,
} from '@suite/contracts';
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonChip,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuTrigger,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonSegmented,
  CommonSparkline,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useNow } from '#app/shell/components/home/age';
import { useShell } from '#app/shell/use-shell';
import { ago, count } from '#app/applets/monitor/shared/look';
import { useMonitorServerStore } from '../stores/server';

// A server's Errors tab (monitor applet design §5.3, MON-12; board PulsarErrors): the groups as a list sorted by last
// seen, count or first seen, filtered by status, each with its source and culprit as chips, New, Regressed or Resolved
// as a badge, and its count and 24 hours as a sparkline; beside it, the chosen group's page: Resolve or Reopen, ···
// with Ignore and Copy, events an hour as bars, and the sample's stack, in-app frames in ink and vendor frames grey,
// each with Open in editor when a Project is linked. The text is the server's after redaction.
const props = defineProps<{ server: MonitorServerDetail; groupId: string | null }>();
const { t } = useI18n();
const ctx = useShell();
const store = useMonitorServerStore();
const now = useNow();
const tr = (key: string, params?: Record<string, unknown>, plural?: number): string =>
  ctx.i18n.t(key, params, plural);

const status = shallowRef<MonitorErrorStatus>('open');
const sort = shallowRef<MonitorErrorSort>('lastSeen');
const counts = computed(() => ({
  open: store.groups.filter((g) => g.status === 'open').length,
  resolved: store.groups.filter((g) => g.status === 'resolved').length,
  ignored: store.groups.filter((g) => g.status === 'ignored').length,
}));
const SORTS: Record<MonitorErrorSort, (a: MonitorErrorGroupSummary, b: MonitorErrorGroupSummary) => number> =
  {
    lastSeen: (a, b) => Date.parse(b.lastSeen) - Date.parse(a.lastSeen),
    firstSeen: (a, b) => Date.parse(b.firstSeen) - Date.parse(a.firstSeen),
    count: (a, b) => b.count - a.count,
  };
const listed = computed(() => store.groups.filter((g) => g.status === status.value).sort(SORTS[sort.value]));
const chosenId = computed(() => props.groupId ?? listed.value[0]?.groupId ?? null);

/** New: first seen in the last day and never regressed. */
const badgeOf = (
  group: MonitorErrorGroupSummary,
): { key: string; tone: 'warning' | 'info' | 'success' } | null =>
  group.status === 'resolved'
    ? { key: 'resolved', tone: 'success' }
    : group.regressedAt !== null
      ? { key: 'regressed', tone: 'warning' }
      : now.value.getTime() - Date.parse(group.firstSeen) < 86_400_000
        ? { key: 'new', tone: 'info' }
        : null;

const group = shallowRef<MonitorErrorGroup | null>(null);
watch(
  [chosenId, () => store.groups],
  async ([id]) => {
    if (id === null) {
      group.value = null;
      return;
    }
    group.value = await ctx.core.monitor.errors.get({ groupId: id }).catch(() => null);
  },
  { immediate: true },
);
const choose = (groupId: string): void =>
  void ctx.commands.execute('monitor.openErrorGroup', { payload: { groupId } }).catch(() => undefined);

async function setStatus(next: MonitorErrorStatus): Promise<void> {
  if (!group.value) return;
  await ctx.core.monitor.errors.setStatus({ groupId: group.value.groupId, status: next });
  await store.refresh();
}
async function copyGroup(): Promise<void> {
  const g = group.value;
  if (!g) return;
  await ctx.platform.clipboard.writeText(
    `${g.title}\n${g.sample.message}${g.sample.detail ? `\n${g.sample.detail}` : ''}`,
  );
  ctx.toasts.show({ kind: 'success', title: t('monitor.errors.copied') });
}

/** The sample's stack: `#n path(line): call` frames, and the "+ N more frames" the core cut. */
const frames = computed(() => {
  const lines = (group.value?.sample.detail ?? '').split('\n');
  return lines.flatMap((line) => {
    const frame = /^#\d+ (.+?)\((\d+)\): (.*)$/.exec(line);
    if (frame)
      return [
        {
          path: frame[1]!,
          line: Number(frame[2]),
          where: `${frame[1]!}:${frame[2]!}`,
          call: frame[3]!,
          vendor: frame[1]!.startsWith('vendor/'),
        },
      ];
    return [];
  });
});
const moreFrames = computed(
  () => /^\+ (\d+) more frames$/m.exec(group.value?.sample.detail ?? '')?.[1] ?? null,
);
const projectId = computed(() => props.server.links[0]?.projectId ?? null);
const openFrame = (frame: { path: string; line: number }): void =>
  void ctx.commands
    .execute('shell.openInEditor', {
      projectId: projectId.value,
      payload: { path: frame.path, line: frame.line },
    })
    .catch(() => undefined);

const hourlyMax = computed(() => Math.max(1, ...(group.value?.hourly ?? [0])));
const SAMPLE_TIME = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
</script>

<template>
  <div
    class="grid items-start gap-4 @4xl:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]"
    data-testid="monitor.errors"
  >
    <CommonCard role="region" class="flex flex-col gap-2 p-2" :aria-label="t('monitor.errors.list')">
      <div class="flex flex-wrap items-center justify-between gap-2 px-1 pt-1">
        <CommonSegmented
          :model-value="status"
          :options="
            (['open', 'resolved', 'ignored'] as const).map((value) => ({
              value,
              label: t(`monitor.errors.status.${value}`, { count: counts[value] }),
            }))
          "
          :aria-label="t('monitor.errors.statusLabel')"
          data-testid="monitor.errors.status"
          @update:model-value="(value) => (status = value as MonitorErrorStatus)"
        />
        <CommonNativeSelect
          v-model="sort"
          class="w-auto"
          :aria-label="t('monitor.errors.sortLabel')"
          data-testid="monitor.errors.sort"
        >
          <CommonNativeSelectOption
            v-for="value in ['lastSeen', 'count', 'firstSeen'] as const"
            :key="value"
            :value="value"
            >{{ t(`monitor.errors.sort.${value}`) }}</CommonNativeSelectOption
          >
        </CommonNativeSelect>
      </div>
      <p
        v-if="listed.length === 0"
        class="text-text-2 m-0 px-3 py-6 text-sm"
        data-testid="monitor.empty.noErrors"
      >
        {{ t(status === 'open' ? 'monitor.empty.noErrors.title' : 'monitor.errors.noneHere') }}
      </p>
      <ul v-else role="list" class="m-0 flex list-none flex-col gap-0.5 p-0">
        <li v-for="item in listed" :key="item.groupId">
          <button
            type="button"
            class="hover:bg-accent-soft focus-visible:ring-ring/50 flex w-full flex-col gap-1.5 rounded-[10px] px-3 py-2.5 text-left outline-none focus-visible:ring-3"
            :class="
              item.groupId === chosenId ? 'bg-accent-soft shadow-[inset_2px_0_0_var(--selection-bar)]' : ''
            "
            :aria-current="item.groupId === chosenId ? 'true' : undefined"
            :data-testid="`monitor.errors.row.${item.groupId}`"
            @click="choose(item.groupId)"
          >
            <span class="flex items-start justify-between gap-3">
              <span class="text-text min-w-0 truncate text-sm font-medium" translate="no">{{
                item.title
              }}</span>
              <span
                class="text-text shrink-0 text-sm font-semibold tabular-nums"
                :data-testid="`monitor.errors.row.${item.groupId}.count`"
                >{{ count(item.count) }}</span
              >
            </span>
            <span class="flex flex-wrap items-center gap-1.5">
              <CommonChip>{{ t(`monitor.errors.kind.${item.kind}`) }}</CommonChip>
              <CommonChip v-if="item.culprit" mono translate="no">{{ item.culprit }}</CommonChip>
              <CommonBadge
                v-if="badgeOf(item)"
                :tone="badgeOf(item)!.tone"
                :data-badge="badgeOf(item)!.key"
                :data-testid="`monitor.errors.row.${item.groupId}.badge`"
                >{{ t(`monitor.errors.badge.${badgeOf(item)!.key}`) }}</CommonBadge
              >
            </span>
            <span class="flex items-center justify-between gap-3">
              <span class="text-text-3 text-xs">{{
                t('monitor.errors.seen', {
                  last: ago(item.lastSeen, now, tr),
                  first: ago(item.firstSeen, now, tr),
                })
              }}</span>
              <CommonSparkline v-if="item.hourly.length > 1" :values="item.hourly" :width="72" :height="18" />
            </span>
          </button>
        </li>
      </ul>
    </CommonCard>

    <CommonCard
      v-if="group"
      role="region"
      class="flex min-w-0 flex-col gap-4 p-5"
      :aria-label="group.title"
      data-testid="monitor.errors.group"
    >
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <h2 class="text-text m-0 truncate text-base font-semibold" translate="no">
            {{ group.title.split(':')[0] }}
          </h2>
          <CommonBadge v-if="badgeOf(group)" :tone="badgeOf(group)!.tone">{{
            t(`monitor.errors.badge.${badgeOf(group)!.key}`)
          }}</CommonBadge>
          <CommonBadge v-if="group.status === 'ignored'" tone="neutral">{{
            t('monitor.errors.badge.ignored')
          }}</CommonBadge>
        </div>
        <div class="flex items-center gap-1.5">
          <CommonDropdownMenu>
            <CommonDropdownMenuTrigger as-child>
              <CommonButton
                variant="ghost"
                size="icon-sm"
                :aria-label="t('monitor.errors.more')"
                data-testid="monitor.errors.menu"
                ><MoreHorizontal aria-hidden="true"
              /></CommonButton>
            </CommonDropdownMenuTrigger>
            <CommonDropdownMenuContent align="end">
              <CommonDropdownMenuItem
                v-if="group.status !== 'ignored'"
                data-testid="monitor.errors.ignore"
                @select="setStatus('ignored')"
                >{{ t('monitor.errors.ignore') }}</CommonDropdownMenuItem
              >
              <CommonDropdownMenuItem data-testid="monitor.errors.copy" @select="copyGroup">{{
                t('monitor.errors.copy')
              }}</CommonDropdownMenuItem>
            </CommonDropdownMenuContent>
          </CommonDropdownMenu>
          <CommonButton
            v-if="group.status === 'open'"
            variant="secondary"
            data-testid="monitor.errors.resolve"
            @click="setStatus('resolved')"
            ><Check aria-hidden="true" />{{ t('monitor.errors.resolve') }}</CommonButton
          >
          <CommonButton
            v-else
            variant="secondary"
            data-testid="monitor.errors.reopen"
            @click="setStatus('open')"
            ><RotateCcw aria-hidden="true" />{{ t('monitor.errors.reopen') }}</CommonButton
          >
        </div>
      </div>
      <p
        class="text-text m-0 font-mono text-[12.5px] break-words"
        translate="no"
        data-testid="monitor.errors.sample"
      >
        {{ group.sample.message }}
      </p>
      <p class="text-text-2 m-0 flex flex-wrap items-center gap-2 text-sm">
        {{
          t('monitor.errors.events', {
            count: count(group.count),
            first: ago(group.firstSeen, now, tr),
            last: ago(group.lastSeen, now, tr),
          })
        }}
        <CommonChip v-if="group.lastRelease" mono>{{
          t('monitor.errors.release', { release: group.lastRelease })
        }}</CommonChip>
      </p>
      <figure class="m-0 flex flex-col gap-1.5">
        <figcaption class="text-text-2 text-sm">{{ t('monitor.errors.hourly') }}</figcaption>
        <div
          class="flex h-[64px] items-end gap-[3px]"
          role="img"
          :aria-label="t('monitor.errors.hourlyLabel', { count: group.hourly.reduce((a, b) => a + b, 0) })"
        >
          <span
            v-for="(n, i) in group.hourly"
            :key="i"
            class="flex-1 rounded-t-[2px]"
            :class="n > 0 ? 'bg-text-3' : 'bg-line-faint'"
            :style="{ height: `${Math.max(2, (n / hourlyMax) * 64)}px` }"
          />
        </div>
        <div class="text-text-3 flex justify-between text-[11px]" aria-hidden="true">
          <span>{{ t('monitor.errors.dayAgo') }}</span
          ><span>{{ t('monitor.health.now') }}</span>
        </div>
      </figure>
      <div class="flex flex-col gap-2">
        <p class="text-text-2 m-0 text-sm">
          {{ t('monitor.errors.sample', { time: SAMPLE_TIME.format(new Date(group.sample.at)) }) }}
        </p>
        <ol
          v-if="frames.length > 0"
          class="bg-surface-1 dark:bg-surface-2 m-0 flex list-none flex-col rounded-[10px] p-1.5"
          :aria-label="t('monitor.errors.stack')"
        >
          <li
            v-for="(frame, n) in frames"
            :key="n"
            class="flex items-center justify-between gap-3 rounded-[6px] px-2 py-1.5"
            :data-testid="`monitor.errors.frame.${n}`"
          >
            <span
              class="min-w-0 truncate font-mono text-[12px]"
              :class="frame.vendor ? 'text-text-3' : 'text-text'"
              translate="no"
              >{{ frame.where }} <span class="text-text-3">{{ frame.call }}</span></span
            >
            <CommonButton
              v-if="projectId && !frame.vendor"
              variant="ghost"
              size="sm"
              class="h-6 shrink-0 px-1.5"
              :data-testid="`monitor.errors.frame.${n}.open`"
              @click="openFrame(frame)"
              >{{ t('monitor.errors.openInEditor') }}</CommonButton
            >
          </li>
          <li v-if="moreFrames" class="text-text-3 px-2 py-1 text-xs">
            {{ t('monitor.errors.moreFrames', { count: moreFrames }) }}
          </li>
        </ol>
        <pre
          v-else-if="group.sample.detail"
          class="bg-surface-1 dark:bg-surface-2 m-0 overflow-x-auto rounded-[10px] p-2.5 font-mono text-[12px] whitespace-pre-wrap"
          translate="no"
          >{{ group.sample.detail }}</pre>
      </div>
    </CommonCard>
  </div>
</template>
