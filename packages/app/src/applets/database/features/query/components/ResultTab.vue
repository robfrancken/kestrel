<script setup lang="ts">
import type { RowRange, SortSpec } from '@suite/contracts';
import { DataGrid, type GridLabels } from '@suite/grid';
import { CommonButton, CommonInput } from '@suite/ui-kit';
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import {
  describeChanges,
  PasteRowsDialog,
  pasteRowsLabels,
  ReviewDialog,
  reviewLabels,
  visibleEditColumns,
} from '#app/shared/edits';
import {
  applyLayout,
  createViewSource,
  emptyLayout,
  mapRanges,
  type ColumnLayout,
} from '#app/shared/grid/column-layout';
import { gridLabels } from '#app/shared/grid/labels';
import { useConnectionsStore } from '#app/shell/stores/connections';
import type { MenuContext } from '#app/shell/types';
import { useShellInternal } from '#app/shell/use-shell';
import { formatCount } from '../composables/display';
import { useEngineName } from '../composables/engine-name';
import type { ResultEntry } from '../composables/run-events';
import { inTransaction } from '../composables/session';
import type { QueryTab } from '../composables/tab-controller';
import EditBar from '../editing/EditBar.vue';
import NotEditableHint from '../editing/NotEditableHint.vue';
import { sourceTableName, useResultEditing } from '../editing/use-result-editing';

// One result sub-tab (WP 2.3 item 4): a read-only grid over the result, its row count, the quick filter, local sort
// through results.view once complete, copy through results.copy, the active row for row detail, and the
// `resultToolbar` menu slot. WP 3.1: an editable result's grid stages edits, with its edit bar and review dialog.
// Database 1.x §4.1: its menu has Edit N rows… and Paste as new rows…, with the paste preview; focusing the grid
// reports `focus: 'grid'` and `grid.editable` (spec 02 §9.2), which query.pasteAsNewRows needs.
const props = defineProps<{
  tab: QueryTab;
  entry: ResultEntry;
  /** The results' header says how many rows already ("500 rows in 11 ms"): the toolbar leaves its count out. */
  countedAbove?: boolean;
}>();
const { t } = useI18n();
const shell = useShellInternal();
const view = props.tab.flow.viewOf(props.entry);
const settings = props.tab.deps.settings;
const resultId = props.entry.info.resultId;
const editing = useResultEditing(props.tab.deps.ctx, props.tab.id, view, () =>
  inTransaction(props.tab.session.value),
);
// The engine's name, for a hint that names it (WP 5.5: asyncMutations).
const engineName = useEngineName(
  props.tab.deps.ctx,
  () => props.tab.deps.connections.infos[props.tab.connectionId]?.engine ?? null,
  () => editing.hint.value === 'asyncMutations',
);

const source = computed(() => editing.source.value);
// The user's column layout, kept while the result is open: every sort or filter is a new view whose columns would
// otherwise reset the grid's header state (C2 gap 12).
const layout = shallowRef<ColumnLayout>(emptyLayout());
// One memoized view per source: the grid reads rows through it, and copy maps its ranges back through `map`.
const columnView = computed(() => applyLayout(source.value.columns.value, layout.value));
const gridSource = computed(() => createViewSource(source.value, () => columnView.value));
// The grid's own text, localized (C2 gap 15).
const labels = computed<GridLabels>(() =>
  gridLabels(t, 'query.grid', t('query.grid.gridName', { result: props.entry.title })),
);
const setLayout = (patch: Partial<ColumnLayout>): void => void (layout.value = { ...layout.value, ...patch });
const rowCount = computed(() => source.value.rowCount.value);
const complete = computed(() => view.complete.value);
const truncated = computed(() => view.info.value.truncated || props.entry.info.truncated);

/** `resultToolbar` contributions, given the tab and this result. */
const actions = computed(() => {
  // The target names the result the grid shows, the sorted or filtered view when there is one, so Export… writes
  // the rows in front of the user (hunt 8 F9). Commits are laid over the stored result, which a contribution such as
  // Export… reads: it says what it leaves out.
  const target = {
    tabId: props.tab.id,
    connectionId: props.tab.connectionId,
    resultId: view.info.value.resultId,
    committed: source.value.patched.value,
  };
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
        // UI-27 (board NebQuery): an action with an icon is an icon button, named by its label.
        icon: shell.commands.get(m.command)?.icon ?? null,
        args: { ...(args && typeof args === 'object' ? args : {}), resultId },
      };
    });
});

function runAction(id: string, args: unknown): void {
  void shell.commands.execute(id, args).catch(() => undefined);
}

const pending = computed(() => editing.edits.pending.value);
const filterLocked = computed(() => !complete.value || editing.locksView.value);
const connections = useConnectionsStore();
const labelsOfReview = computed(() => {
  const config = connections.byId(props.tab.connectionId);
  return reviewLabels(t, 'query.edits.reviewDialog', {
    count: pending.value,
    table: props.entry.info.editable?.table.name ?? '',
    database: config?.name ?? '',
    environment: config?.environment ?? null,
  });
});
const reviewChanges = computed(() => {
  const state = editing.review.review.value;
  return state ? describeChanges(state, editing.edits.columns()) : [];
});
const warnings = computed(() =>
  (editing.review.review.value?.warnings ?? []).map((warning) =>
    t(`query.edits.reviewDialog.warning.${warning.code}`, {
      row: formatCount(warning.row + 1),
      column: source.value.columns.value.find((c) => c.key === warning.column)?.name ?? warning.column,
    }),
  ),
);

function onSort(event: { sort: SortSpec[] }): void {
  if (complete.value && !editing.locksView.value) view.setSort(event.sort);
}

function onFilter(event: Event): void {
  if (!editing.locksView.value) view.setFilter((event.target as HTMLInputElement).value);
}

function discard(): void {
  editing.discard();
}

async function onCopy(event: {
  ranges: RowRange[];
  format: 'tsv' | 'csv' | 'json' | 'markdown' | 'sqlInsert';
  includeHeaders: boolean;
}): Promise<void> {
  // The grid's ranges are in the user's column order and its shown rows; the core copies the stored result's
  // positions. A row a commit updated or inserted has no stored row with its values: Copy would copy others.
  const ranges = source.value.storedRanges(mapRanges(event.ranges, columnView.value.map));
  if (ranges === null) {
    shell.toasts.show({
      kind: 'error',
      title: t('query.result.copyFailed'),
      reason: t('query.result.copyRerun'),
    });
    return;
  }
  try {
    // Copy as SQL INSERT names the result's table when every column comes from one (C2 gap 14).
    const tableName = event.format === 'sqlInsert' ? sourceTableName(view.info.value) : null;
    const { text } = await shell.core.client.results.copy({
      resultId: view.info.value.resultId,
      ...event,
      ranges,
      ...(tableName ? { tableName } : {}),
    });
    await shell.platform.clipboard.writeText(text);
  } catch (error) {
    shell.toasts.show({ kind: 'error', title: t('query.result.copyFailed'), reason: String(error) });
  }
}

function onSelection(event: { ranges: RowRange[]; active: { row: number; column: string } | null }): void {
  editing.onSelection(event);
}

// Paste as new rows (DATA-15): the shared preview over the visible columns, in the user's layout.
const pasteText = computed(() => editing.pastePrompt.value);
const pasteLabels = computed(() => pasteRowsLabels(t, 'query.pasteRows'));
const pasteColumns = computed(() =>
  pasteText.value === null ? [] : visibleEditColumns(editing.edits, columnView.value.columns),
);

/** The grid is ours to report (spec 02 §9.2): the tab content would mark every focus 'other'. */
let gridFocused = false;
function onGridFocusIn(event: FocusEvent): void {
  event.stopPropagation();
  gridFocused = true;
  shell.context.set('focus', 'grid');
  shell.context.set('grid.editable', editing.canEdit.value);
}
/** Focus that leaves the grid (for the row detail panel, a dialog) is no longer the grid's: ⇧⌘V stops applying. */
function onGridFocusOut(event: FocusEvent): void {
  const next = event.relatedTarget;
  if (next instanceof Node && (event.currentTarget as HTMLElement).contains(next)) return;
  gridFocused = false;
  if (shell.context.get('focus') === 'grid') shell.context.set('focus', 'other');
}
// A result that finishes streaming while its grid has focus becomes editable there.
watch(
  () => editing.canEdit.value,
  (editable) => {
    if (gridFocused) shell.context.set('grid.editable', editable);
  },
);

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
    <div class="border-line text-text-2 text-data flex h-9 shrink-0 items-center gap-2 border-b px-2">
      <CommonInput
        class="h-6 w-48 text-xs"
        type="search"
        :model-value="view.filterText.value"
        :disabled="filterLocked"
        :placeholder="t('query.result.filter')"
        :aria-label="t('query.result.filter')"
        :title="
          !complete
            ? t('query.result.streamingHint')
            : editing.locksView.value
              ? t('query.edits.lockedView')
              : t('query.result.filter')
        "
        :data-testid="`query.result.${resultId}.filter`"
        @input="onFilter"
      />
      <span
        v-if="!complete"
        class="text-text-2"
        :title="t('query.result.streamingHint')"
        :data-testid="`query.result.${resultId}.streamingHint`"
      >
        {{ t('query.result.streaming') }}
      </span>
      <!-- One line: a narrow pane had it break into "3 / rows" (hunt 5, design question 7). -->
      <span
        v-if="!countedAbove"
        class="text-text-2 shrink-0 whitespace-nowrap tabular-nums"
        :data-testid="`query.result.${resultId}.count`"
      >
        {{ t('query.result.rows', { n: formatCount(rowCount) }, rowCount) }}
      </span>
      <span v-if="truncated" class="text-text-2" :data-testid="`query.result.${resultId}.truncated`">
        {{ t('query.result.truncated', { n: formatCount(rowCount) }) }}
      </span>
      <NotEditableHint
        v-if="editing.hint.value !== null"
        :reason="editing.hint.value"
        :result-id="resultId"
        :engine="engineName"
      />
      <div class="ml-auto flex items-center gap-1">
        <EditBar v-if="editing.hint.value === null" :editing="editing" :result-id="resultId" />
        <CommonButton
          v-for="action in actions"
          :key="action.id"
          :variant="action.icon ? 'ghost' : 'outline'"
          :size="action.icon ? 'icon-xs' : undefined"
          :class="action.icon ? 'text-text-2' : 'h-6 text-xs'"
          :aria-label="action.icon ? action.label : undefined"
          :title="action.icon ? action.label : undefined"
          :data-testid="`query.result.${resultId}.action.${action.id}`"
          @click="runAction(action.id, action.args)"
        >
          <component :is="action.icon" v-if="action.icon" aria-hidden="true" />
          <template v-else>{{ action.label }}</template>
        </CommonButton>
      </div>
    </div>
    <div
      class="min-h-0 flex-1"
      :data-testid="`query.result.${resultId}.grid`"
      @keydown="editing.onKeydown"
      @focusin="onGridFocusIn"
      @focusout="onGridFocusOut"
    >
      <DataGrid
        :key="view.info.value.resultId"
        :source="gridSource"
        pinnable
        :labels="labels"
        :read-only="!editing.canEdit.value"
        :edit-state="editing.edits.state.value"
        :sort="view.sort.value"
        :null-text="settings.settings['grid.nullText']"
        :row-numbers="settings.settings['grid.rowNumbers']"
        :alternate-rows="settings.settings['grid.alternateRows']"
        :context-menu="editing.contextMenu"
        @sort-change="onSort"
        @column-resize="(e) => setLayout({ widths: { ...layout.widths, [e.column]: Math.round(e.width) } })"
        @column-reorder="(e) => setLayout({ order: [...e.order] })"
        @column-visibility="(e) => setLayout({ hidden: [...e.hidden] })"
        @column-pin="(e) => setLayout({ pinned: [...e.pinned] })"
        @copy="onCopy"
        @selection-change="onSelection"
        @open-cell="onOpenCell"
        @edit="editing.onEdit"
        @set-null="editing.onSetNull"
        @insert-row="editing.onInsertRow"
        @delete-rows="editing.onDeleteRows"
        @paste="editing.onPaste"
      />
    </div>
    <ReviewDialog
      :open="editing.review.open.value"
      :statements="editing.review.review.value?.statements ?? []"
      :changes="reviewChanges"
      :warnings="warnings"
      :error="editing.review.error.value"
      :dialect="tab.dialect()"
      :labels="labelsOfReview"
      :loading="editing.review.loading.value"
      :busy="editing.review.busy.value"
      @commit="editing.commit()"
      @discard="discard"
      @cancel="editing.review.close()"
    />
    <PasteRowsDialog
      :open="pasteText !== null"
      :text="pasteText ?? ''"
      :visible="pasteColumns"
      :table="entry.info.editable?.table.name ?? ''"
      :labels="pasteLabels"
      @add="(plan) => editing.addPastedRows(plan)"
      @cancel="editing.pastePrompt.value = null"
    />
  </div>
</template>
