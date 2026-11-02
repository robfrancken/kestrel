<script setup lang="ts">
import type { ServerStatus, ServerVariable, SuiteError } from '@suite/contracts';
import { CommonButton, CommonInput, CommonToggleGroup, CommonToggleGroupItem } from '@suite/ui-kit';
import { useVirtualizer } from '@tanstack/vue-virtual';
import { computed, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import StatusPill from '#app/shared/components/StatusPill.vue';
import { visibleControls } from '#app/shared/controls';
import { useSidebarRowHeight } from '#app/shared/row-height';
import { formatDuration } from '../composables/format';

// The Server view (WP 5.10 plan §2.9): the status summary as cards (version, uptime, connections and their headroom,
// replication, SSL, features), then the variables or the status counters, searchable and virtualised. The Pending
// restart column shows only when the engine reports it.

const props = defineProps<{
  status: ServerStatus | null;
  variables: ServerVariable[] | null;
  variablesError: SuiteError | null;
  kind: 'variables' | 'status';
  search: string;
}>();
const emit = defineEmits<{ kind: [kind: 'variables' | 'status']; search: [text: string] }>();
const { t } = useI18n();
const rowHeight = useSidebarRowHeight();

const percent = computed(() => {
  const connections = props.status?.connections;
  return connections?.max ? Math.round((connections.current / connections.max) * 100) : null;
});

const cards = computed(() => {
  const status = props.status;
  if (!status) return [];
  const replica = status.replica;
  return [
    { key: 'version', value: visibleControls(status.version) },
    {
      key: 'uptime',
      value:
        status.uptimeSeconds === null
          ? t('serverActivity.server.unknown')
          : formatDuration(status.uptimeSeconds * 1000, t),
    },
    {
      key: 'connections',
      value:
        status.connections.max === null
          ? t('serverActivity.server.noMax', { current: status.connections.current })
          : t('serverActivity.server.headroom', {
              current: status.connections.current,
              max: status.connections.max,
              percent: percent.value ?? 0,
            }),
    },
    {
      key: 'replica',
      value:
        replica === null
          ? t('serverActivity.server.notReplicating')
          : replica.role === 'primary'
            ? t('serverActivity.server.primary')
            : replica.lagSeconds === null
              ? t('serverActivity.server.replicaRole')
              : t('serverActivity.server.replicaLag', { lag: formatDuration(replica.lagSeconds * 1000, t) }),
    },
    {
      key: 'ssl',
      value:
        status.ssl === null
          ? t('serverActivity.server.unknown')
          : t(status.ssl ? 'serverActivity.server.sslOn' : 'serverActivity.server.sslOff'),
    },
    {
      key: 'features',
      value:
        status.features.length === 0
          ? t('serverActivity.server.noFeatures')
          : status.features.map(visibleControls).join(', '),
    },
  ];
});

const needle = computed(() => props.search.trim().toLowerCase());
const shown = computed(() =>
  (props.variables ?? []).filter(
    (variable) =>
      needle.value === '' ||
      variable.name.toLowerCase().includes(needle.value) ||
      variable.value.toLowerCase().includes(needle.value),
  ),
);
const pendingColumn = computed(() =>
  (props.variables ?? []).some((variable) => variable.pendingRestart !== null),
);
const COLUMNS = computed(() =>
  pendingColumn.value
    ? 'grid-cols-[minmax(12rem,1fr)_minmax(10rem,1fr)_10rem_8rem]'
    : 'grid-cols-[minmax(12rem,1fr)_minmax(10rem,1fr)_10rem]',
);

const scroller = useTemplateRef<HTMLElement>('scroller');
const virtualizer = useVirtualizer<HTMLElement, HTMLElement>(
  computed(() => ({
    count: shown.value.length,
    getScrollElement: () => scroller.value,
    estimateSize: () => rowHeight.value * 1.6,
    paddingStart: rowHeight.value,
    overscan: 10,
    initialRect: { width: 900, height: 400 },
  })),
);
const visible = computed(() =>
  virtualizer.value.getVirtualItems().flatMap((item) => {
    const variable = shown.value[item.index];
    return variable ? [{ variable, start: item.start, index: item.index }] : [];
  }),
);
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-3 p-3">
    <section
      class="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-2"
      :aria-label="t('serverActivity.server.label')"
      data-testid="serverActivity.server.status"
    >
      <div
        v-for="card in cards"
        :key="card.key"
        class="bg-surface-1 border-line grid gap-0.5 rounded-lg border p-2.5"
        :data-testid="`serverActivity.server.${card.key}`"
      >
        <span class="text-text-3 text-xs">{{ t(`serverActivity.server.${card.key}`) }}</span>
        <span class="flex items-center gap-2 text-sm">
          {{ card.value }}
          <StatusPill
            v-if="card.key === 'connections' && percent !== null && percent >= 80"
            tone="warning"
            :label="`${percent} %`"
            data-testid="serverActivity.server.headroom"
          />
        </span>
      </div>
    </section>

    <div class="flex flex-wrap items-center gap-2">
      <CommonToggleGroup
        type="single"
        :model-value="kind"
        :aria-label="t('serverActivity.server.kind.label')"
        data-testid="serverActivity.variables.kind"
        @update:model-value="(value) => (value === 'variables' || value === 'status') && emit('kind', value)"
      >
        <CommonToggleGroupItem value="variables" data-testid="serverActivity.variables.kind.variables">{{
          t('serverActivity.server.kind.variables')
        }}</CommonToggleGroupItem>
        <CommonToggleGroupItem value="status" data-testid="serverActivity.variables.kind.status">{{
          t('serverActivity.server.kind.status')
        }}</CommonToggleGroupItem>
      </CommonToggleGroup>
      <CommonInput
        :model-value="search"
        class="h-8 w-64"
        :placeholder="t('serverActivity.server.search')"
        :aria-label="t('serverActivity.server.search')"
        data-testid="serverActivity.variables.search"
        @update:model-value="(value) => emit('search', String(value))"
      />
    </div>

    <ErrorBlock v-if="variablesError" :error="variablesError" :title="t('serverActivity.error.server')" />
    <div
      v-else-if="variables !== null && shown.length === 0"
      class="grid gap-2 py-6 text-center text-sm"
      data-testid="serverActivity.variables.empty"
    >
      <p>{{ t('serverActivity.empty.variables', { query: search.trim() }) }}</p>
      <div>
        <CommonButton size="sm" data-testid="serverActivity.empty.action" @click="emit('search', '')">{{
          t('serverActivity.empty.clearSearch')
        }}</CommonButton>
      </div>
    </div>
    <div
      v-else
      ref="scroller"
      role="table"
      tabindex="0"
      class="focus-visible:ring-ring min-h-0 flex-1 overflow-auto text-sm outline-none focus-visible:ring-1 focus-visible:ring-inset"
      :aria-label="t('serverActivity.server.variablesLabel')"
      :aria-rowcount="shown.length + 1"
      data-testid="serverActivity.variables.list"
    >
      <div
        role="rowgroup"
        class="relative min-w-[40rem]"
        :style="{ height: `${virtualizer.getTotalSize()}px` }"
      >
        <div
          role="row"
          aria-rowindex="1"
          class="border-line text-text-3 bg-background sticky top-0 z-10 grid items-center gap-2 border-b px-2 text-xs"
          :class="COLUMNS"
          :style="{ height: `${rowHeight}px` }"
        >
          <span role="columnheader">{{ t('serverActivity.server.column.name') }}</span>
          <span role="columnheader">{{ t('serverActivity.server.column.value') }}</span>
          <span role="columnheader">{{ t('serverActivity.server.column.source') }}</span>
          <span v-if="pendingColumn" role="columnheader">{{
            t('serverActivity.server.column.pendingRestart')
          }}</span>
        </div>
        <div
          v-for="{ variable, start, index } in visible"
          :key="variable.name"
          role="row"
          :aria-rowindex="index + 2"
          class="text-text-2 absolute top-0 left-0 grid w-full items-start gap-2 px-2 py-1"
          :class="COLUMNS"
          :style="{ transform: `translateY(${start}px)` }"
          data-testid="serverActivity.variables.row"
        >
          <span role="cell" class="min-w-0">
            <span class="text-text block truncate font-mono text-xs">{{
              visibleControls(variable.name)
            }}</span>
            <span v-if="variable.description" class="text-text-3 block truncate text-xs">{{
              visibleControls(variable.description)
            }}</span>
          </span>
          <span role="cell" class="truncate font-mono text-xs">{{ visibleControls(variable.value) }}</span>
          <span role="cell" class="truncate text-xs">{{
            variable.source === null ? t('serverActivity.none') : visibleControls(variable.source)
          }}</span>
          <span v-if="pendingColumn" role="cell">
            <StatusPill
              v-if="variable.pendingRestart"
              tone="warning"
              :label="t('serverActivity.server.pending')"
            />
          </span>
        </div>
      </div>
    </div>
  </div>
</template>
