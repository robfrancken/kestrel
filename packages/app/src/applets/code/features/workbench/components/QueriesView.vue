<script setup lang="ts">
import { CommonButton, CommonToggle } from '@suite/ui-kit';
import { computed, shallowReactive, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { runLens, summaryText, useSlowMs } from '../composables/lens';
import { targetKey } from '../composables/target';
import type { LensGroup, LensQuery } from '../lens';
import type { QueryEvent, RunRecord } from '../stores/runs';
import QueryGroupRow from './QueryGroupRow.vue';
import QueryRow from './QueryRow.vue';

// The queries Laravel ran (run-code design §6 "Output"), through the query lens (query-lens design §3.1): the summary
// line, filter chips (Slow, Duplicates, N+1, Writes; a query shows when it matches any chip on), execution order or
// slowest first, and each N+1 group as one collapsed row. "Open in" the database applet shows only when the run's
// environment links a database connection and that applet's query tabs are there; it opens the SQL with its
// placeholders in a new query tab on that connection.
const NEW_TAB = 'query.newTab';
const FILTERS = ['slow', 'duplicates', 'n1', 'writes'] as const;
type Filter = (typeof FILTERS)[number];
type Row = { kind: 'query'; query: LensQuery } | { kind: 'group'; group: LensGroup; members: LensQuery[] };

const props = defineProps<{ record: RunRecord }>();
const { t } = useI18n();
const shell = useShell();
const slowMs = useSlowMs();
const connectionId = shallowRef<string | null>(null);
const filters = shallowReactive(new Set<Filter>());
const slowestFirst = shallowRef(false);
const opened = shallowReactive(new Set<number>());

const lens = computed(() => runLens(props.record, slowMs.value));
const summary = computed(() => summaryText(lens.value, t));
/** How many queries share each shape (per connection), for `duplicate ×k`. */
const shapeCounts = computed(() => {
  const counts = new Map<string, number>();
  for (const query of lens.value.queries) counts.set(query.key, (counts.get(query.key) ?? 0) + 1);
  return counts;
});

function matches(query: LensQuery): boolean {
  if (filters.size === 0) return true;
  return (
    (filters.has('slow') && query.slow) ||
    (filters.has('duplicates') && query.duplicateOf !== null) ||
    (filters.has('n1') && query.groupId !== null) ||
    (filters.has('writes') && query.write !== null)
  );
}

/** The list: queries in execution order, each N+1 group at its first member's place; or slowest first. */
const rows = computed<Row[]>(() => {
  const { queries, groups } = lens.value;
  const list: Row[] = [];
  const placed = new Set<number>();
  for (const query of queries) {
    if (query.groupId === null) {
      if (matches(query)) list.push({ kind: 'query', query });
      continue;
    }
    if (placed.has(query.groupId)) continue;
    placed.add(query.groupId);
    const group = groups[query.groupId];
    if (!group) continue;
    const members = group.members.flatMap((index) => queries[index] ?? []);
    if (members.some(matches)) list.push({ kind: 'group', group, members });
  }
  if (!slowestFirst.value) return list;
  const time = (row: Row): number => (row.kind === 'query' ? row.query.event.timeMs : row.group.totalMs);
  return [...list].sort((a, b) => time(b) - time(a));
});

function toggleFilter(filter: Filter, on: boolean): void {
  if (on) filters.add(filter);
  else filters.delete(filter);
}

function toggleGroup(id: number): void {
  if (opened.has(id)) opened.delete(id);
  else opened.add(id);
}

watch(
  () => props.record.runId,
  () => opened.clear(),
);

watch(
  () => targetKey(props.record.target),
  async () => {
    connectionId.value = null;
    const target = props.record.target;
    if (target.kind !== 'environment' || !shell.commands.exists(NEW_TAB)) return;
    const asked = targetKey(target);
    const resolved = await shell.core.projects
      .resolve({ projectId: target.projectId, environmentKey: target.environmentKey })
      .catch(() => null);
    if (asked !== targetKey(props.record.target)) return;
    connectionId.value =
      resolved?.links.find((link) => link.applet === 'database' && link.kind === 'connection')?.targetId ??
      null;
  },
  { immediate: true },
);

function open(query: QueryEvent): void {
  if (connectionId.value === null) return;
  void shell.commands
    .execute(NEW_TAB, { sql: query.sql, connectionId: connectionId.value })
    .catch(() => undefined);
}
</script>

<template>
  <p v-if="lens.queries.length === 0" class="text-text-3 p-3 text-xs" data-testid="code.queries.empty">
    {{ t('code.queries.empty') }}
  </p>
  <div v-else class="grid">
    <div
      class="border-line bg-surface-1 sticky top-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1.5"
    >
      <p class="text-text min-w-0 flex-1 text-xs tabular-nums" data-testid="code.queries.summary">
        {{ summary }}
      </p>
      <div class="flex shrink-0 items-center gap-1" role="group" :aria-label="t('code.lens.filters')">
        <CommonToggle
          v-for="filter in FILTERS"
          :key="filter"
          variant="outline"
          size="sm"
          class="h-6 px-2 text-xs"
          :model-value="filters.has(filter)"
          :data-testid="`code.queries.filter.${filter}`"
          @update:model-value="toggleFilter(filter, $event)"
          >{{ t(`code.lens.filter.${filter}`) }}</CommonToggle
        >
      </div>
      <CommonButton
        variant="ghost"
        size="xs"
        class="text-text-2 shrink-0"
        :aria-pressed="slowestFirst"
        data-testid="code.queries.sort"
        @click="slowestFirst = !slowestFirst"
        >{{ t(slowestFirst ? 'code.lens.sort.slowest' : 'code.lens.sort.order') }}</CommonButton
      >
    </div>
    <p v-if="rows.length === 0" class="text-text-3 p-3 text-xs" data-testid="code.queries.filteredOut">
      {{ t('code.lens.filteredOut') }}
    </p>
    <ol v-else class="grid">
      <template v-for="row in rows" :key="row.kind === 'query' ? `q${row.query.index}` : `g${row.group.id}`">
        <QueryRow
          v-if="row.kind === 'query'"
          :query="row.query"
          :shape-count="shapeCounts.get(row.query.key) ?? 1"
          :max-ms="lens.maxMs"
          :target="record.target"
          :can-open="connectionId !== null"
          @open="open(row.query.event)"
        />
        <template v-else>
          <QueryGroupRow
            :group="row.group"
            :max-ms="lens.maxMs"
            :open="opened.has(row.group.id)"
            :target="record.target"
            @toggle="toggleGroup(row.group.id)"
          />
          <template v-if="opened.has(row.group.id)">
            <QueryRow
              v-for="member in row.members"
              :key="`m${member.index}`"
              :query="member"
              :shape-count="shapeCounts.get(member.key) ?? 1"
              :max-ms="lens.maxMs"
              :target="record.target"
              :can-open="connectionId !== null"
              member
              @open="open(member.event)"
            />
          </template>
        </template>
      </template>
    </ol>
  </div>
</template>
