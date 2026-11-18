<script setup lang="ts">
import type { HistoryEntry as Entry } from '@suite/contracts';
import {
  CommonButton,
  CommonInput,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonSpinner,
} from '@suite/ui-kit';
import { useDebounceFn, useVirtualList } from '@vueuse/core';
import { computed, onBeforeUnmount, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { ICONS } from '#app/shared/icons';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useCore, useShell } from '#app/shell/use-shell';
import { createHistorySearch, type HistoryFilters, type HistoryRange } from '../composables/search';
import HistoryEntry from './HistoryEntry.vue';

// The history panel (WP 2.3 item 7): search, filters, a virtualized list that loads the next page near its end,
// per-entry actions, and clearing per connection or everything.
const shell = useShell();
const core = useCore();
const connections = useConnectionsStore();
const { t } = useI18n();

const ROW_HEIGHT = 60;
/** Load the next page when the viewport is this close to the end. */
const PREFETCH_PX = ROW_HEIGHT * 10;

const history = createHistorySearch((query, options) => core.history.search(query, options));
const filters = history.filters;

const canOpen = shell.commands.exists('query.openHistoryEntry');
const insertCommand = shell.commands.exists('query.insertText')
  ? 'query.insertText'
  : shell.commands.exists('query.newTab')
    ? 'query.newTab'
    : null;

const activeConnectionId = computed(() => shell.context.get('connection.id'));
const activeConnectionName = computed(
  () => connections.byId(activeConnectionId.value)?.name ?? activeConnectionId.value ?? '',
);

const source = computed(() => history.entries.value as Entry[]);
const { list, containerProps, wrapperProps } = useVirtualList(source, {
  itemHeight: ROW_HEIGHT,
  overscan: 10,
});

const RANGES: HistoryRange[] = ['any', 'today', 'week', 'month'];
const STATUSES: Entry['status'][] = ['ok', 'error', 'cancelled'];

const text = computed({
  get: () => filters.value.text,
  set: (value: string) => history.setFilters({ text: value }),
});
const connectionFilter = computed({
  get: () => filters.value.connectionId ?? '',
  set: (value: string) => history.setFilters({ connectionId: value || null }),
});
const statusFilter = computed({
  get: () => filters.value.status ?? '',
  set: (value: string) => history.setFilters({ status: (value || null) as HistoryFilters['status'] }),
});
const rangeFilter = computed({
  get: () => filters.value.range,
  set: (value: string) => history.setFilters({ range: value as HistoryRange }),
});

const filtered = computed(
  () =>
    filters.value.text.trim() !== '' ||
    filters.value.connectionId !== null ||
    filters.value.status !== null ||
    filters.value.range !== 'any',
);

function clearFilters(): void {
  history.setFilters({ text: '', connectionId: null, status: null, range: 'any' });
}

/** While the list is scrolled to the top, newly run statements are added; further down, the view stays put. */
let atTop = true;

function onScroll(event: Event): void {
  const el = event.target as HTMLElement;
  atTop = el.scrollTop < ROW_HEIGHT;
  if (el.scrollHeight - el.scrollTop - el.clientHeight < PREFETCH_PX) void history.loadMore();
}

async function open(entry: Entry): Promise<void> {
  await shell.commands.execute('query.openHistoryEntry', { historyId: entry.id });
}

async function insert(entry: Entry): Promise<void> {
  if (insertCommand === 'query.insertText') await shell.commands.execute(insertCommand, { text: entry.sql });
  else if (insertCommand) await shell.commands.execute(insertCommand, { sql: entry.sql });
}

async function copy(entry: Entry): Promise<void> {
  await shell.platform.clipboard.writeText(entry.sql);
  shell.toasts.show({ kind: 'success', title: t('history.copied') });
}

async function remove(entry: Entry): Promise<void> {
  await core.history.delete({ ids: [entry.id] });
  history.remove([entry.id]);
}

async function clear(scope: 'connection' | 'all'): Promise<void> {
  const connectionId = activeConnectionId.value;
  if (scope === 'connection' && !connectionId) return;
  const confirmed = await shell.dialogs.confirm({
    title: t(scope === 'all' ? 'history.clear.allTitle' : 'history.clear.connectionTitle'),
    message:
      scope === 'all'
        ? t('history.clear.allMessage')
        : t('history.clear.connectionMessage', { name: activeConnectionName.value }),
    confirmLabel: t('history.clear.confirm'),
    destructive: true,
  });
  if (!confirmed) return;
  await core.history.clear(scope === 'all' || !connectionId ? {} : { connectionId });
  await history.refresh();
}

// The core records history for every statement it runs and has no history event (spec 02 §5.16), so a console entry
// from anything but the app's own introspection means there may be a new entry.
const refreshSoon = useDebounceFn(() => {
  if (atTop) void history.refresh();
}, 500);
const off = core.on('console.entry', (entry) => {
  if (entry.origin !== 'app') void refreshSoon();
});

onMounted(() => void history.refresh());
onBeforeUnmount(() => {
  off();
  history.dispose();
});
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="history.panel">
    <div class="border-line-faint flex shrink-0 flex-col gap-1.5 border-b p-2">
      <div class="flex items-center gap-1">
        <CommonInput
          v-model="text"
          type="search"
          class="h-7 flex-1 text-xs"
          :placeholder="t('history.search.placeholder')"
          :aria-label="t('history.search.label')"
          data-testid="history.search"
        />
        <CommonButton
          v-if="activeConnectionId"
          size="icon"
          variant="ghost"
          class="size-7"
          :aria-label="t('history.clear.connection')"
          :title="t('history.clear.connection')"
          data-testid="history.clear.connection"
          @click="clear('connection')"
        >
          <component :is="ICONS.clear" class="size-3.5" />
        </CommonButton>
        <CommonButton
          size="icon"
          variant="ghost"
          class="size-7"
          :aria-label="t('history.clear.all')"
          :title="t('history.clear.all')"
          data-testid="history.clear.all"
          @click="clear('all')"
        >
          <component :is="ICONS.clear" class="size-3.5" />
        </CommonButton>
      </div>
      <!-- Each filter keeps its words: the row wraps rather than cutting them ("All conn"; hunt 5, design question 7). -->
      <div class="flex flex-wrap gap-1">
        <CommonNativeSelect
          v-model="connectionFilter"
          class="h-7 w-auto flex-auto py-0 text-xs"
          :aria-label="t('history.filter.connection')"
          data-testid="history.filter.connection"
        >
          <CommonNativeSelectOption value="">{{
            t('history.filter.allConnections')
          }}</CommonNativeSelectOption>
          <CommonNativeSelectOption v-for="c in connections.connections" :key="c.id" :value="c.id">
            {{ c.name }}
          </CommonNativeSelectOption>
        </CommonNativeSelect>
        <CommonNativeSelect
          v-model="statusFilter"
          class="h-7 w-auto flex-auto py-0 text-xs"
          :aria-label="t('history.filter.status')"
          data-testid="history.filter.status"
        >
          <CommonNativeSelectOption value="">{{ t('history.filter.anyStatus') }}</CommonNativeSelectOption>
          <CommonNativeSelectOption v-for="s in STATUSES" :key="s" :value="s">
            {{ t(`history.status.${s}`) }}
          </CommonNativeSelectOption>
        </CommonNativeSelect>
        <CommonNativeSelect
          v-model="rangeFilter"
          class="h-7 w-auto flex-auto py-0 text-xs"
          :aria-label="t('history.filter.range')"
          data-testid="history.filter.range"
        >
          <CommonNativeSelectOption v-for="r in RANGES" :key="r" :value="r">
            {{ t(`history.filter.ranges.${r}`) }}
          </CommonNativeSelectOption>
        </CommonNativeSelect>
      </div>
    </div>

    <div v-if="history.error.value" class="shrink-0 p-2" data-testid="history.error" role="alert">
      <ErrorBlock :error="history.error.value" :title="t('history.error')" />
      <CommonButton
        size="sm"
        variant="outline"
        class="mt-2"
        data-testid="history.error.retry"
        @click="history.refresh()"
        >{{ t('history.retry') }}</CommonButton
      >
    </div>
    <div
      v-if="history.entries.value.length === 0 && history.loading.value && !history.error.value"
      class="text-muted-foreground flex min-h-0 flex-1 items-center justify-center gap-2 text-xs"
      role="status"
      data-testid="history.loading"
    >
      <CommonSpinner class="size-3.5" />{{ t('history.loading') }}
    </div>
    <div
      v-else-if="history.entries.value.length === 0 && history.done.value && !history.error.value"
      class="min-h-0 flex-1"
      data-testid="history.empty"
    >
      <EmptyState
        :title="filtered ? t('history.empty.noMatchTitle') : t('history.empty.title')"
        :description="filtered ? t('history.empty.noMatch') : t('history.empty.description')"
        :action="filtered ? undefined : { label: t('history.empty.newQuery'), commandId: 'query.newTab' }"
        :clear="filtered ? clearFilters : undefined"
      />
    </div>
    <div
      v-else
      v-bind="containerProps"
      class="min-h-0 flex-1"
      role="list"
      :aria-label="t('history.panel.title')"
      data-testid="history.list"
      @scroll.passive="onScroll"
    >
      <div v-bind="wrapperProps">
        <div v-for="item in list" :key="item.data.id" role="listitem" :style="{ height: `${ROW_HEIGHT}px` }">
          <HistoryEntry
            :entry="item.data"
            :can-open="canOpen"
            :insert-mode="
              insertCommand === null ? null : insertCommand === 'query.insertText' ? 'cursor' : 'newTab'
            "
            @open="open(item.data)"
            @insert="insert(item.data)"
            @copy="copy(item.data)"
            @delete="remove(item.data)"
          />
        </div>
      </div>
      <div class="flex justify-center p-2 text-xs">
        <CommonButton
          v-if="!history.done.value"
          size="sm"
          variant="ghost"
          :disabled="history.loading.value"
          data-testid="history.loadMore"
          @click="history.loadMore()"
        >
          {{ history.loading.value ? t('history.loading') : t('history.loadMore') }}
        </CommonButton>
        <span v-else class="text-muted-foreground" data-testid="history.end">{{ t('history.end') }}</span>
      </div>
    </div>
  </div>
</template>
