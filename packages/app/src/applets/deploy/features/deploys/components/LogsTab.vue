<script setup lang="ts">
import { DEPLOY_LOG_FOLLOWS_MAX, type DeployLogSource, type DeployTarget } from '@suite/contracts';
import { ArrowDownToLine, ChevronsUp, Lock, RefreshCw } from '@lucide/vue';
import {
  CommonButton,
  CommonCheckbox,
  CommonLabel,
  CommonNotice,
  CommonSpinner,
  CommonToggleGroup,
  CommonToggleGroupItem,
} from '@suite/ui-kit';
import { useVirtualizer } from '@tanstack/vue-virtual';
import { computed, nextTick, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatDateTime } from '#app/shared/dates';
import { useShell } from '#app/shell/use-shell';
import { canReadEarlier, logRows, type LogRow } from '../composables/logs';
import { useLogsView } from '../composables/logs-view';
import type { Releases } from '../composables/releases';
import { useServerChoice } from '../composables/server-choice';
import { shortSha } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import LogsDeploys from './LogsDeploys.vue';
import ServerPicker from './ServerPicker.vue';

// The Logs tab (deploy applet design §4.1, deploy Phase 4 plan §3.2; UI design pass, board OrbLogs): a switch between
// Deploys (this computer's deploys, step by step, LogsDeploys.vue), The app (the app's, PHP-FPM's and each worker's
// logs) and nginx (its access and error logs). The two server views show the environment's logs of that kind on its
// Server, each one that can't be read saying why; up to DEPLOY_LOG_FOLLOWS_MAX of them on screen, merged by time, with
// the deploys from the Server's history between the lines; Follow (off until pressed), Load earlier lines, and how
// many lines a follow skipped to keep up. Switching views hides the other view's logs, which stops their follows. With
// several Servers, a picker chooses which one; the markers are the migrate Server's history, which every deploy of the
// environment writes. Log lines are the Server's own text, masked there and by the core: they render as text nodes,
// never HTML, and are never logged. The server views' home is now {applet.monitor}'s Logs tab (monitor applet design
// §2.2, MON-30): a link card leads them there, and they stay below it, served as before.
const ROW_PX = 18;
const props = defineProps<{ target: DeployTarget; releases: Releases }>();
const { t } = useI18n();
const store = useTargetsStore();

const serverId = useServerChoice(() => props.target);
const ctx = useShell();
const openMonitor = (): void => {
  if (serverId.value)
    void ctx.commands
      .execute('monitor.openServer', { payload: { serverId: serverId.value, tab: 'logs' } })
      .catch(() => undefined);
};

const view = useLogsView(
  () => store.projectId,
  () => props.target,
  () => serverId.value,
);

const byId = computed(() => new Map(view.sources.value.map((source) => [source.id, source])));

const SEGMENTS = ['deploys', 'app', 'nginx'] as const;
type Segment = (typeof SEGMENTS)[number];
const segment = shallowRef<Segment>('deploys');
const groupOf = (source: DeployLogSource | undefined): Segment =>
  source?.kind === 'nginxAccess' || source?.kind === 'nginxError' ? 'nginx' : 'app';
const inSegment = (id: string): boolean => groupOf(byId.value.get(id)) === segment.value;
const segmentSources = computed(() =>
  view.sources.value.filter((source) => groupOf(source) === segment.value),
);

/** Shows a view; a server view hides the other view's logs, and shows its own first readable one if none is. */
async function onSegment(value: unknown): Promise<void> {
  if (!(SEGMENTS as readonly unknown[]).includes(value)) return;
  segment.value = value as Segment;
  if (segment.value === 'deploys') return;
  for (const id of view.shown.value.filter((each) => !inSegment(each))) await view.toggle(id);
  if (view.shown.value.some(inSegment)) return;
  const first = segmentSources.value.find((source) => source.available);
  if (first) await view.toggle(first.id);
}
const isShown = (source: string): boolean => view.shown.value.includes(source);
const full = computed(() => view.shown.value.length >= DEPLOY_LOG_FOLLOWS_MAX);
const earlier = computed(() => Object.values(view.logs.value).some(canReadEarlier));
/** Why Follow, Load earlier lines or Refresh is off: no log picked, every log at its start, or a read. */
const followOff = computed(() => (view.shown.value.length === 0 ? t('deploy.off.logs.pick') : null));
const earlierOff = computed(() => (earlier.value ? null : (followOff.value ?? t('deploy.off.logs.atStart'))));
const refreshOff = computed(() => (view.loading.value ? t('deploy.off.logs.loading') : null));
/** Each reason said once, under the toolbar. */
const off = computed(() =>
  [refreshOff.value, earlierOff.value ?? followOff.value].filter((reason) => reason !== null).join(' '),
);
const dropped = computed(() => Object.values(view.dropped.value).reduce((sum, n) => sum + n, 0));
const read = computed(() => view.shown.value.every((source) => view.logs.value[source] !== undefined));

function label(source: DeployLogSource | undefined): string {
  if (source === undefined) return '';
  if (source.kind === 'worker')
    return t('deploy.logs.source.worker', { name: source.id.slice('worker:'.length) });
  return t(`deploy.logs.source.${source.kind}`);
}

const rows = computed(() =>
  logRows(
    view.shown.value.flatMap((source) => {
      const log = view.logs.value[source];
      return log === undefined ? [] : [{ source, log }];
    }),
    props.releases.data.value?.history.items ?? [],
  ),
);
const named = computed(() => view.shown.value.length > 1);

function markerText(row: Extract<LogRow, { kind: 'marker' }>): string {
  const { entry } = row;
  const words = { at: formatDateTime(row.at), kind: t(`deploy.kind.${entry.kind}`) };
  if (row.edge === 'started')
    return t('deploy.logs.marker.started', {
      ...words,
      ref: entry.branch ?? '',
      sha: shortSha(entry.sha),
      by: entry.by,
    });
  const outcome = t(`deploy.state.${entry.outcome}`);
  return entry.releaseId === null
    ? t('deploy.logs.marker.finishedWithout', { ...words, outcome })
    : t('deploy.logs.marker.finished', { ...words, outcome, release: entry.releaseId });
}

const stick = shallowRef(true);
const scroller = useTemplateRef<HTMLElement>('scroller');
const virtualizer = useVirtualizer<HTMLElement, HTMLElement>(
  computed(() => ({
    count: rows.value.length,
    getScrollElement: () => scroller.value,
    estimateSize: () => ROW_PX,
    getItemKey: (index: number) => rows.value[index]?.key ?? index,
    overscan: 20,
    initialRect: { width: 800, height: 600 },
  })),
);
/** The rows on screen, each with its place. */
const visible = computed(() =>
  virtualizer.value.getVirtualItems().flatMap((item) => {
    const row = rows.value[item.index];
    return row === undefined ? [] : [{ item, row }];
  }),
);

// New lines keep the end in view while it's in view; earlier lines read above keep the lines on screen where they were.
watch(rows, async (now, before) => {
  const first = before[0]?.key;
  const added = first === undefined ? -1 : now.findIndex((row) => row.key === first);
  await nextTick();
  const el = scroller.value;
  if (el === null) return;
  if (stick.value) el.scrollTop = el.scrollHeight;
  else if (added > 0) el.scrollTop += added * ROW_PX;
});

function onScroll(): void {
  const el = scroller.value;
  if (el) stick.value = el.scrollHeight - el.scrollTop - el.clientHeight <= 4;
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-3" data-testid="deploy.logs">
    <CommonNotice v-if="segment !== 'deploys' && serverId" tone="info" data-testid="deploy.logs.monitorLink">
      {{ t('deploy.logs.monitorLink') }}
      <template #action>
        <CommonButton
          variant="secondary"
          size="sm"
          data-testid="deploy.logs.openMonitor"
          @click="openMonitor"
          >{{ t('deploy.logs.openMonitor') }}</CommonButton
        >
      </template>
    </CommonNotice>
    <CommonToggleGroup
      type="single"
      variant="outline"
      size="sm"
      :spacing="0"
      :model-value="segment"
      :aria-label="t('deploy.logs.views')"
      class="shrink-0 self-start"
      data-testid="deploy.logs.segment"
      @update:model-value="onSegment"
    >
      <CommonToggleGroupItem
        v-for="each in SEGMENTS"
        :key="each"
        :value="each"
        class="px-3 text-xs"
        :data-testid="`deploy.logs.segment.${each}`"
        >{{ t(`deploy.logs.segments.${each}`) }}</CommonToggleGroupItem
      >
    </CommonToggleGroup>
    <LogsDeploys v-if="segment === 'deploys'" :target="target" />
    <div v-show="segment !== 'deploys'" class="flex min-h-0 flex-1 flex-col gap-2">
      <div class="flex shrink-0 flex-wrap items-center gap-2">
        <ServerPicker v-model="serverId" :servers="target.servers" tab="logs" />
        <CommonButton
          size="sm"
          :variant="view.following.value ? 'secondary' : 'ghost'"
          :aria-pressed="view.following.value"
          :disabled-reason="followOff"
          data-testid="deploy.logs.follow"
          @click="view.setFollowing(!view.following.value)"
        >
          <ArrowDownToLine class="size-3.5" aria-hidden="true" />
          {{ t('deploy.logs.follow') }}
        </CommonButton>
        <CommonButton
          size="sm"
          variant="ghost"
          :disabled-reason="earlierOff"
          data-testid="deploy.logs.earlier"
          @click="view.readEarlier()"
        >
          <ChevronsUp class="size-3.5" aria-hidden="true" />
          {{ t('deploy.logs.earlier') }}
        </CommonButton>
        <span v-if="dropped > 0" class="text-text-3 text-xs" data-testid="deploy.logs.dropped">{{
          t('deploy.logs.dropped', { n: dropped }, dropped)
        }}</span>
        <CommonSpinner v-if="view.loading.value" class="text-text-3 size-3.5" aria-hidden="true" />
        <CommonButton
          size="sm"
          variant="ghost"
          class="ml-auto"
          :disabled-reason="refreshOff"
          data-testid="deploy.logs.refresh"
          @click="view.load(true)"
        >
          <RefreshCw class="size-3.5" aria-hidden="true" />
          {{ t('deploy.logs.refresh') }}
        </CommonButton>
      </div>
      <p v-if="off" class="text-text-3 shrink-0 text-xs" data-testid="deploy.logs.disabledReason">
        {{ off }}
      </p>
      <fieldset class="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1">
        <legend class="sr-only">{{ t('deploy.logs.sources') }}</legend>
        <span v-for="source in segmentSources" :key="source.id" class="flex items-center gap-1.5 text-xs">
          <CommonCheckbox
            :id="`deploy-logs-${source.id}`"
            :model-value="isShown(source.id)"
            :disabled="!source.available || (full && !isShown(source.id))"
            :data-testid="`deploy.logs.source.${source.id}`"
            @update:model-value="view.toggle(source.id)"
          />
          <CommonLabel :for="`deploy-logs-${source.id}`" class="text-xs" :title="source.path">{{
            label(source)
          }}</CommonLabel>
          <span v-if="source.reason" class="text-text-3" :data-testid="`deploy.logs.reason.${source.id}`">{{
            t(`deploy.logs.unavailable.${source.reason}`)
          }}</span>
        </span>
        <span v-if="full" class="text-text-3 text-xs">{{
          t('deploy.logs.limit', { n: DEPLOY_LOG_FOLLOWS_MAX })
        }}</span>
      </fieldset>
      <p
        v-if="view.failure.value"
        class="text-text-2 text-sm"
        role="status"
        data-testid="deploy.logs.failure"
      >
        {{ view.failure.value }}
      </p>
      <p
        v-for="(ending, source) in view.ended.value"
        :key="source"
        class="text-text-2 flex items-center gap-2 text-xs"
        role="status"
        :data-testid="`deploy.logs.ended.${source}`"
      >
        {{ t(`deploy.logs.ended.${ending}`, { source: label(byId.get(source)) }) }}
        <CommonButton
          size="sm"
          variant="outline"
          :data-testid="`deploy.logs.keepFollowing.${source}`"
          @click="view.keepFollowing(source)"
        >
          {{ t('deploy.logs.keepFollowing') }}
        </CommonButton>
      </p>
      <div
        ref="scroller"
        role="log"
        aria-live="off"
        tabindex="0"
        class="bg-surface-2 focus-visible:ring-ring min-h-0 flex-1 overflow-auto rounded-md font-mono text-[11.5px] outline-none focus-visible:ring-2"
        :aria-label="t('deploy.logs.view')"
        data-testid="deploy.logs.view"
        @scroll.passive="onScroll"
      >
        <p v-if="view.shown.value.length === 0" class="text-text-3 p-3 font-sans text-xs">
          {{ t('deploy.logs.pick') }}
        </p>
        <p v-else-if="read && rows.length === 0" class="text-text-3 p-3 font-sans text-xs">
          {{ t('deploy.logs.empty') }}
        </p>
        <div
          v-else
          class="relative min-w-full"
          :style="{ height: `${virtualizer.getTotalSize()}px`, width: 'max-content' }"
        >
          <template v-for="{ item, row } in visible" :key="row.key">
            <div
              v-if="row.kind === 'marker'"
              class="border-accent text-text absolute top-0 left-0 min-w-full border-t px-3 font-sans font-medium whitespace-pre"
              :style="{
                height: `${ROW_PX}px`,
                lineHeight: `${ROW_PX}px`,
                transform: `translateY(${item.start}px)`,
              }"
              :data-testid="`deploy.logs.marker.${row.entry.deployId}.${row.edge}`"
              data-log-marker
            >
              {{ markerText(row) }}
            </div>
            <div
              v-else
              class="text-text-2 absolute top-0 left-0 min-w-full px-3 whitespace-pre"
              :style="{
                height: `${ROW_PX}px`,
                lineHeight: `${ROW_PX}px`,
                transform: `translateY(${item.start}px)`,
              }"
              data-log-line
            >
              <span v-if="named" class="text-text-3 mr-2 inline-block min-w-24">{{
                label(byId.get(row.source))
              }}</span
              >{{ row.text
              }}<span v-if="row.cut" class="text-text-3 ml-2" data-cut>{{ t('deploy.logs.cut') }}</span>
            </div>
          </template>
        </div>
      </div>
    </div>
    <p
      class="bg-neutral-soft text-text-2 inline-flex shrink-0 items-center gap-2 self-start rounded-[10px] px-3 py-2 text-xs"
    >
      <Lock class="size-3.5 shrink-0" aria-hidden="true" />
      {{ t('deploy.logs.readHint') }}
    </p>
  </div>
</template>
