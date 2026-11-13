<script setup lang="ts">
import type { ConsoleEntry, SafetyOrigin } from '@suite/contracts';
import { CommonButton, CommonChip, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { Copy } from '@lucide/vue';
import { useVirtualList } from '@vueuse/core';
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import { visibleControls } from '#app/shared/controls';
import { ICONS, STATUS_ICONS } from '#app/shared/icons';
import { useSidebarRowHeight } from '#app/shared/row-height';
import { useShell } from '#app/shell/use-shell';
import { useConsoleLogStore } from '../stores/console';

// The console log panel (WP 2.3 item 9): the active connection's statements, newest last, filtered by origin and
// status, virtualized. It follows new entries while scrolled to the bottom. An agent's statement (origin `mcp`, WP 5.18)
// shows its agent's name beside its origin's dot. UI-27 (board NebConsole): the count as a chip, each origin as a
// coloured dot and its name in that colour, and a failed row tinted red.
const shell = useShell();
const store = useConsoleLogStore();
const { t, locale } = useI18n();

const rowHeight = useSidebarRowHeight();
const ORIGINS: SafetyOrigin[] = [
  'editor',
  'grid',
  'structure',
  'import',
  'sqlFile',
  'restore',
  'app',
  'startup',
  'mcp',
  'ai',
];
const STATUSES: ConsoleEntry['status'][] = ['ok', 'error', 'cancelled'];
/** An origin's colour, from the applet accents and the status tones; the rest stay grey. */
const ORIGIN_COLORS: Partial<Record<SafetyOrigin, { dot: string; text: string }>> = {
  editor: { dot: 'bg-applet-database', text: 'text-applet-database' },
  grid: { dot: 'bg-applet-sites', text: 'text-applet-sites' },
  ai: { dot: 'bg-applet-code', text: 'text-applet-code' },
  mcp: { dot: 'bg-applet-review', text: 'text-applet-review' },
  import: { dot: 'bg-warning', text: 'text-warning' },
  restore: { dot: 'bg-warning', text: 'text-warning' },
};
const colorOf = (origin: SafetyOrigin) => ORIGIN_COLORS[origin] ?? { dot: 'bg-text-3', text: 'text-text-2' };
const STATUS_CLASSES = {
  ok: 'text-success',
  error: 'text-destructive',
  cancelled: 'text-muted-foreground',
};

const origin = ref<SafetyOrigin | ''>('');
const status = ref<ConsoleEntry['status'] | ''>('');

function clearFilters(): void {
  origin.value = '';
  status.value = '';
}
const connectionId = computed(() => shell.context.get('connection.id'));

const forConnection = computed(() => store.entries.filter((e) => e.connectionId === connectionId.value));
const shown = computed(() =>
  origin.value === '' && status.value === ''
    ? forConnection.value
    : forConnection.value.filter(
        (e) =>
          (origin.value === '' || e.origin === origin.value) &&
          (status.value === '' || e.status === status.value),
      ),
);

const { list, containerProps, wrapperProps, scrollTo } = useVirtualList(shown, {
  itemHeight: () => rowHeight.value,
  overscan: 20,
});

/** Follow new entries only while the view is at the bottom, so reading older ones isn't interrupted. */
let atBottom = true;
function onScroll(event: Event): void {
  const el = event.target as HTMLElement;
  atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < rowHeight.value * 2;
}
watch(
  () => shown.value.length,
  async (length) => {
    if (!atBottom || length === 0) return;
    await nextTick();
    scrollTo(length - 1);
  },
);

const number = computed(() => new Intl.NumberFormat(locale.value));
const time = computed(
  () =>
    new Intl.DateTimeFormat(locale.value, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      fractionalSecondDigits: 3,
      hour12: false,
    }),
);

const count = computed(() =>
  shown.value.length === 1
    ? t('console-log.countOne')
    : t('console-log.count', { count: number.value.format(shown.value.length) }),
);

function duration(ms: number): string {
  return ms < 1000
    ? t('console-log.duration.ms', { value: number.value.format(Math.round(ms)) })
    : t('console-log.duration.s', {
        value: new Intl.NumberFormat(locale.value, { maximumFractionDigits: 1 }).format(ms / 1000),
      });
}

function rows(entry: ConsoleEntry): string {
  if (entry.rowCount !== null)
    return entry.rowCount === 1
      ? t('console-log.rowsOne')
      : t('console-log.rowsMany', { count: number.value.format(entry.rowCount) });
  if (entry.rowsAffected !== null)
    return entry.rowsAffected === 1
      ? t('console-log.affectedOne')
      : t('console-log.affectedMany', { count: number.value.format(entry.rowsAffected) });
  return '';
}

/** "MCP · claude-code" for an agent's statement (WP 5.18, MCP-6): the agent's own name for itself, shown as text. */
const originLabel = (entry: ConsoleEntry): string =>
  entry.origin === 'mcp' && entry.agent
    ? t('console-log.origin.mcpAgent', { agent: visibleControls(entry.agent) })
    : t(`console-log.origin.${entry.origin}`);

/** Statements are shown on one line. */
const oneLine = (sql: string): string => sql.replace(/\s+/g, ' ').trim();

async function copy(entry: ConsoleEntry): Promise<void> {
  await shell.platform.clipboard.writeText(entry.sql);
  shell.toasts.show({ kind: 'success', title: t('console-log.copied') });
}

function clear(): void {
  if (connectionId.value) store.clear(connectionId.value);
  atBottom = true;
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="console-log.panel">
    <div class="border-line-faint flex shrink-0 items-center gap-1.5 border-b px-3 py-1.5 text-xs">
      <CommonChip class="mr-auto tabular-nums" data-testid="console-log.count">{{ count }}</CommonChip>
      <CommonNativeSelect
        v-model="origin"
        class="h-6 py-0 text-xs"
        :aria-label="t('console-log.filter.origin')"
        data-testid="console-log.filter.origin"
      >
        <CommonNativeSelectOption value="">{{ t('console-log.filter.anyOrigin') }}</CommonNativeSelectOption>
        <CommonNativeSelectOption v-for="o in ORIGINS" :key="o" :value="o">
          {{ t(`console-log.origin.${o}`) }}
        </CommonNativeSelectOption>
      </CommonNativeSelect>
      <CommonNativeSelect
        v-model="status"
        class="h-6 py-0 text-xs"
        :aria-label="t('console-log.filter.status')"
        data-testid="console-log.filter.status"
      >
        <CommonNativeSelectOption value="">{{ t('console-log.filter.anyStatus') }}</CommonNativeSelectOption>
        <CommonNativeSelectOption v-for="s in STATUSES" :key="s" :value="s">
          {{ t(`console-log.status.${s}`) }}
        </CommonNativeSelectOption>
      </CommonNativeSelect>
      <CommonButton
        size="icon"
        variant="ghost"
        class="size-6"
        :aria-label="t('console-log.clear')"
        :title="t('console-log.clear')"
        data-testid="console-log.clear"
        @click="clear"
      >
        <component :is="ICONS.clear" class="size-3.5" />
      </CommonButton>
    </div>
    <div v-if="shown.length === 0" class="min-h-0 flex-1" data-testid="console-log.empty">
      <EmptyState
        :title="forConnection.length > 0 ? t('console-log.empty.noMatchTitle') : t('console-log.empty.title')"
        :description="
          forConnection.length > 0 ? t('console-log.empty.noMatch') : t('console-log.empty.description')
        "
        :action="
          forConnection.length > 0
            ? undefined
            : { label: t('console-log.empty.newQuery'), commandId: 'query.newTab' }
        "
        :clear="forConnection.length > 0 ? clearFilters : undefined"
      />
    </div>
    <div
      v-else
      v-bind="containerProps"
      class="min-h-0 flex-1 font-mono text-xs"
      role="log"
      :aria-label="t('console-log.panel.list')"
      data-testid="console-log.list"
      @scroll.passive="onScroll"
    >
      <div v-bind="wrapperProps">
        <div
          v-for="{ data: entry } in list"
          :key="entry.id"
          class="group flex items-center gap-3 px-3"
          :class="entry.status === 'error' ? 'bg-danger-soft' : 'hover:bg-surface-3'"
          :style="{ height: `${rowHeight}px` }"
          :data-origin="entry.origin"
          :data-status="entry.status"
          data-testid="console-log.entry"
        >
          <span class="text-muted-foreground shrink-0 tabular-nums">{{
            time.format(new Date(entry.startedAt))
          }}</span>
          <span
            class="flex max-w-48 shrink-0 items-center gap-1.5 truncate font-sans"
            :class="colorOf(entry.origin).text"
            data-testid="console-log.entry.origin"
            ><span
              class="size-1.5 shrink-0 rounded-full"
              :class="colorOf(entry.origin).dot"
              aria-hidden="true"
              data-testid="console-log.entry.dot"
            /><span class="truncate">{{ originLabel(entry) }}</span></span
          >
          <component
            :is="STATUS_ICONS[entry.status]"
            class="size-3.5 shrink-0"
            :class="STATUS_CLASSES[entry.status]"
            role="img"
            :aria-label="t(`console-log.status.${entry.status}`)"
          />
          <span class="text-muted-foreground w-14 shrink-0 text-right tabular-nums">
            {{ duration(entry.durationMs) }}
          </span>
          <span class="text-muted-foreground w-24 shrink-0 truncate font-sans tabular-nums">{{
            rows(entry)
          }}</span>
          <span class="min-w-0 flex-1 truncate" :title="entry.sql" translate="no">{{
            oneLine(entry.sql)
          }}</span>
          <span
            v-if="entry.error"
            class="text-destructive max-w-[40%] shrink truncate font-sans"
            :title="entry.error"
          >
            {{ entry.error }}
          </span>
          <CommonButton
            size="icon"
            variant="ghost"
            class="size-5 shrink-0"
            :aria-label="t('console-log.copy')"
            :title="t('console-log.copy')"
            data-testid="console-log.entry.copy"
            @click="copy(entry)"
          >
            <Copy class="size-3" />
          </CommonButton>
        </div>
      </div>
    </div>
  </div>
</template>
