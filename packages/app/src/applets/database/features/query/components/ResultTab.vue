<script setup lang="ts">
import type { RowRange, SortSpec } from '@suite/contracts';
import { DataGrid } from '@suite/grid';
import { CommonButton, CommonInput } from '@suite/ui-kit';
import { computed, onBeforeUnmount } from 'vue';
import { useI18n } from 'vue-i18n';

import type { MenuContext } from '../../../../../shell/types';
import { useShellInternal } from '../../../../../shell/use-shell';
import { formatCount } from '../composables/display';
import type { ResultEntry } from '../composables/run-events';
import type { QueryTab } from '../composables/tab-controller';

// One result sub-tab (WP 2.3 item 4): a read-only grid over the result, its row count, the quick filter, local sort
// through results.view once complete, copy through results.copy, the active row for row detail, and the
// `resultToolbar` menu slot.
const props = defineProps<{ tab: QueryTab; entry: ResultEntry }>();
const { t } = useI18n();
const shell = useShellInternal();
const view = props.tab.flow.viewOf(props.entry);
const settings = props.tab.deps.settings;
const resultId = props.entry.info.resultId;

const source = computed(() => view.source.value);
const rowCount = computed(() => source.value.rowCount.value);
const complete = computed(() => view.complete.value);
const truncated = computed(() => view.info.value.truncated || props.entry.info.truncated);

/** `resultToolbar` contributions, given the tab and this result. */
const actions = computed(() => {
  const target = { tabId: props.tab.id, connectionId: props.tab.connectionId };
  const context = new Proxy(shell.context.view, {
    get: (keys, key): unknown => (key === 'target' ? target : (Reflect.get(keys, key) as unknown)),
  }) as MenuContext;
  return shell.registry.menus
    .filter(
      (m) =>
        m.menu === 'resultToolbar' &&
        shell.commands.exists(m.command) &&
        shell.commands.inScope(m.command) &&
        (m.when?.(context) ?? true),
    )
    .sort((a, b) => (a.group ?? '').localeCompare(b.group ?? '') || (a.order ?? 0) - (b.order ?? 0))
    .map((m) => {
      const args = m.args?.(context);
      return {
        id: m.command,
        label: t(m.title ?? shell.commands.get(m.command)?.title ?? m.command),
        args: { ...(args && typeof args === 'object' ? args : {}), resultId },
      };
    });
});

function runAction(id: string, args: unknown): void {
  void shell.commands.execute(id, args).catch(() => undefined);
}

function onSort(event: { sort: SortSpec[] }): void {
  if (complete.value) view.setSort(event.sort);
}

function onFilter(event: Event): void {
  view.setFilter((event.target as HTMLInputElement).value);
}

async function onCopy(event: {
  ranges: RowRange[];
  format: 'tsv' | 'csv' | 'json' | 'markdown' | 'sqlInsert';
  includeHeaders: boolean;
}): Promise<void> {
  try {
    const { text } = await shell.core.client.results.copy({ resultId: view.info.value.resultId, ...event });
    await shell.platform.clipboard.writeText(text);
  } catch (error) {
    shell.toasts.show({ kind: 'error', title: t('query.result.copyFailed'), description: String(error) });
  }
}

function onSelection(event: { active: { row: number; column: string } | null }): void {
  const activeRow = shell.services.get('activeRow');
  if (!event.active) return;
  const row = event.active.row;
  activeRow.set({
    source: 'result',
    tabId: props.tab.id,
    resultId,
    columns: source.value.columns.value,
    rowIndex: row,
    values: source.value.getRow(row) ?? [],
    editable: false,
  });
}

function onOpenCell(): void {
  if (shell.commands.exists('rowDetail.toggle'))
    void shell.commands.execute('rowDetail.toggle').catch(() => undefined);
}

onBeforeUnmount(() => {
  const activeRow = shell.services.get('activeRow');
  if (activeRow.get()?.resultId === resultId) activeRow.set(null);
});
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" :data-testid="`query.result.${resultId}`">
    <div class="flex h-8 shrink-0 items-center gap-2 border-b px-2 text-xs">
      <CommonInput
        class="h-6 w-48 text-xs"
        type="search"
        :model-value="view.filterText.value"
        :disabled="!complete"
        :placeholder="t('query.result.filter')"
        :aria-label="t('query.result.filter')"
        :title="complete ? t('query.result.filter') : t('query.result.streamingHint')"
        :data-testid="`query.result.${resultId}.filter`"
        @input="onFilter"
      />
      <span
        v-if="!complete"
        class="text-muted-foreground"
        :title="t('query.result.streamingHint')"
        :data-testid="`query.result.${resultId}.streamingHint`"
      >
        {{ t('query.result.streaming') }}
      </span>
      <span class="text-muted-foreground tabular-nums" :data-testid="`query.result.${resultId}.count`">
        {{ t('query.result.rows', { n: formatCount(rowCount) }, rowCount) }}
      </span>
      <span
        v-if="truncated"
        class="text-muted-foreground"
        :data-testid="`query.result.${resultId}.truncated`"
      >
        {{ t('query.result.truncated', { n: formatCount(rowCount) }) }}
      </span>
      <div class="ml-auto flex items-center gap-1">
        <CommonButton
          v-for="action in actions"
          :key="action.id"
          variant="ghost"
          class="h-6 text-xs"
          :data-testid="`query.result.${resultId}.action.${action.id}`"
          @click="runAction(action.id, action.args)"
        >
          {{ action.label }}
        </CommonButton>
      </div>
    </div>
    <div class="min-h-0 flex-1">
      <DataGrid
        :key="view.info.value.resultId"
        :source="source"
        read-only
        :sort="view.sort.value"
        :null-text="settings.settings['grid.nullText']"
        :row-numbers="settings.settings['grid.rowNumbers']"
        :alternate-rows="settings.settings['grid.alternateRows']"
        @sort-change="onSort"
        @copy="onCopy"
        @selection-change="onSelection"
        @open-cell="onOpenCell"
      />
    </div>
  </div>
</template>
