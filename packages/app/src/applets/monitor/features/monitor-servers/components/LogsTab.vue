<script setup lang="ts">
import { Copy, Radio } from '@lucide/vue';
import type {
  MonitorLogEntry,
  MonitorLogLevel,
  MonitorLogSource,
  MonitorServerDetail,
} from '@suite/contracts';
import {
  CommonBadge,
  CommonButton,
  CommonChip,
  CommonInput,
  CommonMoreFold,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonSegmented,
  CommonSwitch,
  type CommonStatusTone,
} from '@suite/ui-kit';
import { computed, onUnmounted, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { useMonitorServerStore } from '../stores/server';

// A server's Logs tab (monitor applet design §5.3, MON-7 to MON-11; board PulsarLogs), a working surface: the sources
// on the left, each with its switch and, when the login can't read it, the reason and the fix folded under More; above
// the list, search, levels, the time range and Live. A row is the time, a source chip, a level badge and the first
// line in mono; it opens to the detail (a stack trace) with Open error group and Copy. The lines are the server's own
// text after redaction: shown as text. Live announces "Live" and "Paused", never each line.
const props = defineProps<{ server: MonitorServerDetail }>();
const { t } = useI18n();
const ctx = useShell();
const store = useMonitorServerStore();

const text = shallowRef('');
type Level = 'all' | 'errors' | 'warnings' | 'info';
const MIN_LEVEL: Record<Level, MonitorLogLevel | undefined> = {
  all: undefined,
  errors: 4,
  warnings: 3,
  info: 2,
};
const level = shallowRef<Level>('all');
type Range = '1h' | '24h' | '7d';
const RANGE_MS: Record<Range, number> = { '1h': 3_600_000, '24h': 86_400_000, '7d': 7 * 86_400_000 };
const range = shallowRef<Range>('24h');
const live = shallowRef(false);
const entries = shallowRef<MonitorLogEntry[]>([]);
const next = shallowRef<string | null>(null);
const opened = shallowRef<string | null>(null);
const PAGE = 100;

const sourceIds = computed(() => {
  const chosen = store.logSources;
  const enabled = store.sources.filter((s) => s.enabled && s.available).map((s) => s.id);
  return chosen === null ? enabled : enabled.filter((id) => chosen.includes(id));
});
const filter = computed(() => ({
  ...(text.value.trim() === '' ? {} : { text: text.value.trim() }),
  ...(MIN_LEVEL[level.value] === undefined ? {} : { minLevel: MIN_LEVEL[level.value] }),
  sourceIds: sourceIds.value,
  from: new Date(Date.now() - RANGE_MS[range.value]).toISOString(),
}));

let searchTimer: ReturnType<typeof setTimeout> | undefined;
async function search(more = false): Promise<void> {
  const found = await ctx.core.monitor.logs.search({
    serverId: props.server.serverId,
    filter: filter.value,
    limit: PAGE,
    ...(more && next.value ? { cursor: next.value } : {}),
  });
  entries.value = more ? [...entries.value, ...found.entries] : found.entries;
  next.value = found.nextCursor;
}
watch([level, range, sourceIds], () => void search(), { immediate: true });
watch(text, () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => void search(), 250);
});

async function setLive(on: boolean): Promise<void> {
  live.value = on;
  await ctx.core.monitor.logs.live({ serverId: props.server.serverId, on });
}
const matches = (entry: MonitorLogEntry): boolean => {
  const f = filter.value;
  if (!f.sourceIds.includes(entry.sourceId)) return false;
  if (f.minLevel !== undefined && entry.level < f.minLevel) return false;
  const terms = (f.text ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const body = `${entry.message}\n${entry.detail ?? ''}`.toLowerCase();
  return terms.every((term) => body.includes(term));
};
const stopAppended = ctx.core.on('monitor.logs.appended', (payload) => {
  if (payload.serverId !== props.server.serverId || !live.value) return;
  entries.value = [...payload.entries.filter(matches), ...entries.value].slice(0, 1000);
});
onUnmounted(() => {
  stopAppended();
  clearTimeout(searchTimer);
  if (live.value)
    void ctx.core.monitor.logs.live({ serverId: props.server.serverId, on: false }).catch(() => undefined);
  store.logSources = null;
});

const LEVEL_WORDS: Record<MonitorLogLevel, string> = {
  0: 'debug',
  1: 'debug',
  2: 'info',
  3: 'warning',
  4: 'error',
  5: 'critical',
};
const LEVEL_TONES: Record<MonitorLogLevel, CommonStatusTone> = {
  0: 'neutral',
  1: 'neutral',
  2: 'neutral',
  3: 'warning',
  4: 'danger',
  5: 'danger',
};
const sourceOf = (id: string): MonitorLogSource | undefined => store.sources.find((s) => s.id === id);
const TIME = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const firstLine = (message: string): string => message.split('\n')[0] ?? '';

async function toggleSource(source: MonitorLogSource, enabled: boolean): Promise<void> {
  await ctx.core.monitor.logs.setSource({ serverId: props.server.serverId, sourceId: source.id, enabled });
  await store.refresh();
}
/** The fix for a source the login can't read (MON-7), as a command the user runs. */
const fixOf = (source: MonitorLogSource): string | null =>
  source.reason === 'admGroup'
    ? `sudo usermod -aG adm ${props.server.access.login}`
    : source.reason === 'journalGroup'
      ? `sudo usermod -aG systemd-journal ${props.server.access.login}`
      : null;
async function copy(text: string): Promise<void> {
  await ctx.platform.clipboard.writeText(text);
  ctx.toasts.show({ kind: 'success', title: t('monitor.logs.copied') });
}
async function addSource(): Promise<void> {
  const path = await ctx.dialogs.prompt({
    title: t('monitor.logs.addTitle'),
    label: t('monitor.logs.addLabel'),
    confirmLabel: t('monitor.logs.addConfirm'),
  });
  if (path === null || path.trim() === '') return;
  const trimmed = path.trim();
  try {
    await ctx.core.monitor.logs.addSource({
      serverId: props.server.serverId,
      path: trimmed,
      kind: trimmed.endsWith('laravel.log') ? 'laravel' : 'generic',
    });
    await store.refresh();
  } catch {
    ctx.toasts.show({ kind: 'warning', title: t('monitor.logs.addRefused', { path: trimmed }) });
  }
}
const openGroup = (groupId: string): void =>
  void ctx.commands.execute('monitor.openErrorGroup', { payload: { groupId } }).catch(() => undefined);
</script>

<template>
  <div class="grid gap-4 @3xl:grid-cols-[220px_minmax(0,1fr)]" data-testid="monitor.logs">
    <aside class="flex flex-col gap-1" :aria-label="t('monitor.logs.sources')">
      <h2 class="text-text-3 m-0 px-1 pb-1 text-xs font-medium">
        {{ t('monitor.logs.sources') }}<span class="ml-1.5">{{ store.sources.length }}</span>
      </h2>
      <div v-for="source in store.sources" :key="source.id" class="flex flex-col rounded-[10px] px-2 py-1.5">
        <div class="flex items-center gap-2">
          <CommonSwitch
            :model-value="source.enabled && source.available"
            :disabled="!source.available"
            :aria-label="source.label"
            :data-testid="`monitor.logs.source.${source.id}`"
            @update:model-value="(on: boolean) => toggleSource(source, on)"
          />
          <span class="text-text min-w-0 flex-1 truncate text-sm" translate="no">{{ source.label }}</span>
          <CommonBadge
            v-if="!source.available"
            tone="warning"
            :data-testid="`monitor.logs.source.${source.id}.blocked`"
            >{{ t('monitor.logs.noAccess') }}</CommonBadge
          >
        </div>
        <CommonMoreFold
          v-if="!source.available && source.reason"
          :label="t('monitor.logs.more')"
          class="pl-11"
          :data-testid="`monitor.logs.source.${source.id}.more`"
        >
          <p class="text-text-2 m-0 text-xs">
            {{
              t(`monitor.logs.reason.${source.reason}`, { login: server.access.login, path: source.locator })
            }}
          </p>
          <div v-if="fixOf(source)" class="mt-1.5 flex items-center gap-1.5">
            <code class="bg-neutral-soft rounded px-1.5 py-0.5 text-xs">{{ fixOf(source) }}</code>
            <CommonButton
              variant="ghost"
              size="icon-sm"
              :aria-label="t('monitor.logs.copyFix')"
              :data-testid="`monitor.logs.source.${source.id}.copyFix`"
              @click="copy(fixOf(source)!)"
              ><Copy aria-hidden="true"
            /></CommonButton>
          </div>
        </CommonMoreFold>
      </div>
      <CommonButton
        variant="ghost"
        size="sm"
        class="self-start"
        data-testid="monitor.logs.addSource"
        @click="addSource"
        >{{ t('monitor.logs.addFile') }}</CommonButton
      >
    </aside>

    <section class="flex min-w-0 flex-col gap-3" :aria-label="t('monitor.logs.lines')">
      <div class="flex flex-wrap items-center gap-2">
        <CommonInput
          v-model="text"
          type="search"
          class="min-w-48 flex-1"
          :placeholder="t('monitor.logs.searchPlaceholder')"
          :aria-label="t('monitor.logs.search')"
          data-testid="monitor.logs.search"
        />
        <CommonSegmented
          :model-value="level"
          :options="
            (['all', 'errors', 'warnings', 'info'] as const).map((value) => ({
              value,
              label: t(`monitor.logs.level.${value}`),
            }))
          "
          :aria-label="t('monitor.logs.levels')"
          data-testid="monitor.logs.level"
          @update:model-value="(value) => (level = value as Level)"
        />
        <CommonNativeSelect
          v-model="range"
          class="w-auto"
          :aria-label="t('monitor.logs.range')"
          data-testid="monitor.logs.range"
        >
          <CommonNativeSelectOption
            v-for="value in ['1h', '24h', '7d'] as const"
            :key="value"
            :value="value"
            >{{ t(`monitor.logs.rangeOption.${value}`) }}</CommonNativeSelectOption
          >
        </CommonNativeSelect>
        <CommonButton
          :variant="live ? 'default' : 'secondary'"
          size="sm"
          :aria-pressed="live"
          data-testid="monitor.logs.live"
          @click="setLive(!live)"
          ><Radio aria-hidden="true" />{{ t('monitor.logs.live') }}</CommonButton
        >
        <span class="sr-only" role="status" aria-live="polite">{{
          t(live ? 'monitor.logs.liveOn' : 'monitor.logs.liveOff')
        }}</span>
      </div>
      <CommonChip v-if="store.logSources" class="self-start" data-testid="monitor.logs.filtered">
        {{ t('monitor.logs.filteredTo', { count: sourceIds.length }, sourceIds.length) }}
      </CommonChip>

      <p
        v-if="entries.length === 0"
        class="text-text-2 m-0 py-6 text-center text-sm"
        data-testid="monitor.logs.empty"
      >
        {{
          t(store.sources.some((s) => s.available) ? 'monitor.logs.nothing' : 'monitor.empty.noLogs.title', {
            login: server.access.login,
          })
        }}
      </p>
      <ol
        v-else
        class="bg-background dark:bg-card m-0 flex list-none flex-col rounded-[14px] p-1.5 shadow-[0_0_0_1px_var(--border)]"
        :aria-label="t('monitor.logs.lines')"
      >
        <li v-for="(entry, n) in entries" :key="entry.id" class="border-line-faint border-t first:border-t-0">
          <button
            type="button"
            class="hover:bg-accent-soft focus-visible:ring-ring/50 grid w-full grid-cols-[auto_auto_auto_minmax(0,1fr)] items-baseline gap-2.5 rounded-[8px] px-2.5 py-1.5 text-left outline-none focus-visible:ring-3"
            :aria-expanded="opened === entry.id"
            :data-testid="`monitor.logs.entry.${n}`"
            @click="opened = opened === entry.id ? null : entry.id"
          >
            <span class="text-text-3 font-mono text-xs tabular-nums">{{
              TIME.format(new Date(entry.at))
            }}</span>
            <CommonChip translate="no">{{ sourceOf(entry.sourceId)?.label ?? entry.sourceId }}</CommonChip>
            <CommonBadge :tone="LEVEL_TONES[entry.level]" :dot="false">{{
              t(`monitor.logs.levelWord.${LEVEL_WORDS[entry.level]}`)
            }}</CommonBadge>
            <span class="text-text truncate font-mono text-[12.5px]" translate="no">{{
              firstLine(entry.message)
            }}</span>
          </button>
          <div
            v-if="opened === entry.id"
            class="flex flex-col gap-2 px-2.5 pb-2.5"
            :data-testid="`monitor.logs.entry.${n}.detail`"
          >
            <pre
              class="bg-surface-1 dark:bg-surface-2 text-text-2 m-0 overflow-x-auto rounded-[8px] p-2.5 font-mono text-[12px] whitespace-pre-wrap"
              translate="no"
              >{{ entry.detail === null ? entry.message : `${entry.message}\n${entry.detail}` }}</pre>
            <div class="flex gap-2">
              <CommonButton
                v-if="entry.groupId"
                variant="secondary"
                size="sm"
                :data-testid="`monitor.logs.entry.${n}.group`"
                @click="openGroup(entry.groupId)"
                >{{ t('monitor.logs.openGroup') }}</CommonButton
              >
              <CommonButton
                variant="ghost"
                size="sm"
                :data-testid="`monitor.logs.entry.${n}.copy`"
                @click="copy(entry.detail === null ? entry.message : `${entry.message}\n${entry.detail}`)"
                ><Copy aria-hidden="true" />{{ t('monitor.logs.copy') }}</CommonButton
              >
            </div>
          </div>
        </li>
      </ol>
      <CommonButton
        v-if="next"
        variant="ghost"
        class="self-center"
        data-testid="monitor.logs.more"
        @click="search(true)"
        >{{ t('monitor.logs.showMore') }}</CommonButton
      >
    </section>
  </div>
</template>
