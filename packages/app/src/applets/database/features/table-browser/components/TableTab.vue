<script setup lang="ts">
import type { SortSpec } from '@suite/contracts';
import { DataGrid, type GridLabels } from '@suite/grid';
import { CommonActionPill, CommonBadge, CommonCard, CommonNotice, CommonSpinner } from '@suite/ui-kit';
import { Lock } from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import TableViewSwitch from '#app/shared/components/TableViewSwitch.vue';
import { dialectOf } from '#app/shared/dialect';
import { describeChanges, ReviewDialog, reviewLabels } from '#app/shared/edits';
import { fixAction } from '#app/shared/through-app';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useSettingsStore } from '#app/shell/stores/settings';
import type { TabOf } from '#app/shell/types';
import { foreignKeyLabels } from '#app/shared/foreign-keys';
import { gridLabels } from '#app/shared/grid/labels';
import { useShellInternal } from '#app/shell/use-shell';
import { confirmDiscard } from '../composables/discard';
import { setMenuSource } from '../composables/editing';
import { enumTone } from '../composables/enum-tone';
import { formatCount } from '../composables/format';
import { useTableBrowserStore } from '../stores/table-tabs';
import type { TablePayload } from '../types';
import FilterBar from './filters/FilterBar.vue';
import FkCellEditor from './FkCellEditor.vue';
import PasteRowsHost from './PasteRowsHost.vue';
import PendingDialog from './PendingDialog.vue';
import ReferencedByDialog from './ReferencedByDialog.vue';
import StatusLine from './StatusLine.vue';
import TableHeader from './TableHeader.vue';
import TablePager from './TablePager.vue';
import TableToolbar from './TableToolbar.vue';

// The `table` tab (WP 2.2; UI-21, board NebTable): the page header (the name, chips for the connection and the rows,
// the environment), the Data / Structure switch beside the toolbar, filters, the grid in a card over the current page
// (in the user's column layout, with staged edits drawn over it), the floating pill while changes aren't saved
// ("N unsaved changes · Undo · Review"), the status line and the pager, plus the review (each change in words, the SQL
// folded), pending-changes and paste-as-new-rows dialogs. Its state is the tab's controller (stores/table-tabs.ts), which outlives this component when another tab
// is shown.
const props = defineProps<{ tab: TabOf<TablePayload> }>();
const internal = useShellInternal();
const shell = internal.featureContext;
const settings = useSettingsStore();
const i18n = useI18n();
const { t } = i18n;
const controller = useTableBrowserStore().ensure(props.tab.id, props.tab.payload);
const { editing, edits, review, foreignKeys } = controller;

const source = computed(() => controller.columns.source.value);
const sort = computed<SortSpec[]>(() => controller.payload.value.sort);
const table = computed(() => controller.payload.value.ref.name);
const notEditable = computed(() => controller.notEditable.value);
const editDisabledReason = computed(() => {
  switch (notEditable.value) {
    case null:
      return null;
    case 'readOnly':
      return t('tableBrowser.banner.readOnly');
    case 'notTable':
      return t('tableBrowser.banner.notTable');
    case 'noKey':
      return t('tableBrowser.banner.noKey');
    case 'asyncMutations':
      return t('tableBrowser.banner.asyncMutations');
    case 'loading':
      return t('tableBrowser.banner.loading');
    default:
      return '';
  }
});
const hasSelection = computed(() => editing.selection.value.active !== null);

const labels = computed<GridLabels>(() =>
  gridLabels(t, 'tableBrowser.grid', t('tableBrowser.grid.gridName', { table: table.value })),
);

// Foreign-key columns get the picker as their editor (database 1.x §3.1).
const pickerColumns = computed(() => [...foreignKeys.pickerColumns.value]);
const pickerLabels = computed(() => foreignKeyLabels(t, 'tableBrowser.foreignKeys.picker'));
// UI-21 (board NebTable): an enum column's values show as status badges.
const enumColumns = computed(() =>
  controller.gridColumns.value.filter((column) => (column.enumValues?.length ?? 0) > 0).map((c) => c.key),
);

const pending = computed(() => edits.pending.value);
const hasStructure = computed(() => shell.commands.exists('structure.open'));
// A page that fails says what to check on a table, not the query editor's "Fix the statement": no statement here is the
// user's. A hint from the core stays.
const pageError = computed(() => {
  const error = controller.error.value;
  if (error?.code !== 'QUERY_ERROR' || error.hint) return error;
  const hint = controller.payload.value.filters
    ? 'tableBrowser.pageError.filtered'
    : 'tableBrowser.pageError.hint';
  return { ...error, hint: t(hint) };
});
// Workflow #4, beside Review: the staged change through the Project's Laravel app.
const fix = computed(() =>
  pending.value > 0
    ? fixAction(shell, edits, () => ({
        ref: controller.payload.value.ref,
        keyColumns: controller.keyColumns.value ?? [],
      }))
    : null,
);
const connections = useConnectionsStore();
const labelsOfReview = computed(() => {
  const config = connections.byId(controller.payload.value.ref.connectionId);
  return reviewLabels(t, 'tableBrowser.review', {
    count: pending.value,
    table: table.value,
    database: config?.name ?? controller.payload.value.ref.database ?? '',
    environment: config?.environment ?? null,
  });
});
const changes = computed(() => {
  const state = review.review.value;
  return state ? describeChanges(state, edits.columns()) : [];
});
const warnings = computed(() => {
  const columns = controller.gridColumns.value;
  return (review.review.value?.warnings ?? []).map((warning) =>
    t(`tableBrowser.review.warning.${warning.code}`, {
      row: formatCount(warning.row + 1),
      column: columns.find((c) => c.key === warning.column)?.name ?? warning.column,
    }),
  );
});

async function commit(): Promise<void> {
  const outcome = await review.commit();
  if (outcome.status !== 'applied') return;
  const count = outcome.updated.length + outcome.inserted.length + outcome.deleted.length;
  shell.toasts.show({ kind: 'success', title: t('tableBrowser.review.committed', { count }, count) });
  // Show the rows as the database has them now: returned values, real keys of inserted rows.
  await controller.refresh();
}

function discard(): void {
  edits.discard();
  review.close();
  editing.publishActiveRow();
}

function onFocusIn(event: FocusEvent): void {
  // The tab content would mark every focus 'other': the grid is ours to report (spec 02 §9.2).
  event.stopPropagation();
  const inGrid = (event.target as HTMLElement | null)?.closest('[data-testid="tableBrowser.grid"]') !== null;
  shell.context.set('focus', inGrid ? 'grid' : 'other');
  if (inGrid) shell.context.set('grid.editable', notEditable.value === null);
}

/** Focus that leaves the grid for somewhere outside the tab (the row detail panel, a dialog) is no longer the grid's:
 *  grid commands such as ⇧⌘V stop applying. Inside the tab, the next focusin reports it. */
function onGridFocusOut(event: FocusEvent): void {
  const next = event.relatedTarget;
  const grid = event.currentTarget as HTMLElement;
  if (next instanceof Node && grid.contains(next)) return;
  if (shell.context.get('focus') === 'grid') shell.context.set('focus', 'other');
}

// Other features' `gridContext` items, read from the shell's registry when the menu opens.
onMounted(() =>
  setMenuSource((menu, context) =>
    internal.registry.menus
      .filter(
        (m) =>
          m.menu === menu &&
          internal.commands.exists(m.command) &&
          internal.commands.inScope(m.command) &&
          (m.when?.(context as never) ?? true),
      )
      .sort((a, b) => (a.group ?? '').localeCompare(b.group ?? '') || (a.order ?? 0) - (b.order ?? 0))
      .map((m) => {
        const key = m.title ?? internal.commands.get(m.command)?.title ?? m.command;
        return { command: m.command, label: i18n.te(key) ? t(key) : key, args: m.args?.(context as never) };
      }),
  ),
);

// A tab restored at startup can mount before its connection is open: load once it is.
watch(
  () => shell.context.get('connection.state'),
  (state) => {
    if (
      state === 'ready' &&
      (controller.error.value || !controller.result.value) &&
      !controller.loading.value
    )
      void controller.load();
  },
);

// The row detail panel follows the active row, staged values included, the page's rows as they arrive, and the
// structure (bulk edit's unique columns).
watch(
  () => [
    edits.state.value,
    controller.source.value,
    controller.source.value?.version.value,
    controller.structure.value,
  ],
  () => editing.publishActiveRow(),
);
onBeforeUnmount(() => {
  const activeRow = shell.services.get('activeRow');
  if (activeRow.get()?.tabId === controller.tabId) activeRow.set(null);
});
</script>

<template>
  <!-- The grid keeps room for a few rows: a window too short for them (200% zoom) scrolls the tab instead. -->
  <div
    class="flex h-full min-h-0 flex-col overflow-y-auto"
    data-testid="tableBrowser.tab"
    @focusin="onFocusIn"
  >
    <TableHeader :controller="controller" :fix="fix" />
    <div class="flex flex-wrap items-center justify-between gap-2 px-8 pb-3">
      <TableViewSwitch
        v-if="hasStructure"
        current="data"
        :table-ref="controller.payload.value.ref"
        test-id-prefix="tableBrowser.header"
      />
      <TableToolbar
        :controller="controller"
        :edit-disabled-reason="editDisabledReason"
        :row-edits="notEditable !== 'asyncMutations'"
        :has-selection="hasSelection"
        @refresh="controller.refresh()"
        @toggle-filters="controller.setFiltersOpen(!controller.payload.value.filtersOpen)"
        @add-row="editing.addRow()"
        @duplicate="editing.duplicateSelected()"
        @delete="editing.deleteSelected()"
      />
    </div>
    <FilterBar
      v-if="controller.payload.value.filtersOpen"
      :controller="controller"
      :engine="shell.context.get('connection.engine')"
    />
    <CommonNotice
      v-if="notEditable === 'noKey' || notEditable === 'notTable' || notEditable === 'asyncMutations'"
      class="mx-8 mb-2"
      :data-testid="`tableBrowser.banner.${notEditable}`"
    >
      {{ editDisabledReason }}
    </CommonNotice>
    <div class="relative mx-8 flex min-h-40 flex-1 flex-col">
      <CommonCard
        class="relative min-h-0 flex-1 gap-0 overflow-hidden py-0"
        data-testid="tableBrowser.grid"
        @keydown="editing.onKeydown"
        @focusout="onGridFocusOut"
      >
        <ErrorBlock v-if="pageError" :error="pageError" class="m-2" />
        <DataGrid
          v-else-if="source"
          :source="source"
          :sort="sort"
          :edit-state="edits.state.value"
          :read-only="notEditable !== null || controller.loading.value"
          :null-text="settings.get('grid.nullText')"
          :row-numbers="settings.get('grid.rowNumbers')"
          :alternate-rows="settings.get('grid.alternateRows')"
          :labels="labels"
          pinnable
          :context-menu="editing.contextMenu"
          @sort-change="(event) => controller.setSort(event.sort)"
          @header-filter="(event) => controller.headerFilter(event.column)"
          @column-resize="controller.columns.onResize"
          @column-reorder="controller.columns.onReorder"
          @column-visibility="controller.columns.onVisibility"
          @column-pin="controller.columns.onPin"
          @selection-change="editing.onSelection"
          @edit="editing.onEdit"
          @set-null="editing.onSetNull"
          @insert-row="editing.onInsertRow"
          @delete-rows="editing.onDeleteRows"
          @paste="editing.onPaste"
          @copy="editing.onCopy"
          @follow-fk="editing.onFollowFk"
          @open-cell="shell.commands.exists('rowDetail.toggle') && shell.commands.execute('rowDetail.toggle')"
        >
          <template v-for="key in enumColumns" :key="key" #[`cell-${key}`]="{ value }">
            <CommonBadge
              v-if="typeof value === 'string' && value !== ''"
              :tone="enumTone(value)"
              class="max-w-full"
              translate="no"
              data-testid="tableBrowser.enumBadge"
              ><span class="truncate">{{ value }}</span></CommonBadge
            >
            <span v-else-if="value === null" data-cell class="grid-value is-null">{{
              settings.get('grid.nullText')
            }}</span>
          </template>
          <template v-for="key in pickerColumns" :key="key" #[`editor-${key}`]="editor">
            <FkCellEditor :editor="editor" :foreign-keys="foreignKeys" :labels="pickerLabels" />
          </template>
        </DataGrid>
        <div
          v-if="controller.loading.value"
          class="text-text-2 bg-background/80 absolute top-0 right-0 flex items-center gap-2 p-2 text-xs"
          data-testid="tableBrowser.loading"
        >
          <CommonSpinner class="size-3" />
          {{ t('tableBrowser.tab.loading') }}
        </div>
      </CommonCard>
      <CommonActionPill
        v-if="pending > 0"
        class="absolute bottom-4 left-1/2 z-10 w-max max-w-full -translate-x-1/2 [&_[data-slot=action-pill-text]]:min-w-0"
        :undo-label="t('tableBrowser.header.undo')"
        :action-label="t('tableBrowser.header.review')"
        data-testid="tableBrowser.changes"
        @undo="confirmDiscard(shell, controller)"
        @action="review.start()"
      >
        <!-- One line, as wide as it needs (hunt 5, design question 7): centred from the middle, the pill had only half
             the panel and its words broke over three lines. Cut short only if the panel itself is too narrow. -->
        <span
          class="block truncate"
          :title="t('tableBrowser.header.pending', { count: formatCount(pending) }, pending)"
          data-testid="tableBrowser.toolbar.pending"
          >{{ t('tableBrowser.header.pending', { count: formatCount(pending) }, pending) }}</span
        >
      </CommonActionPill>
    </div>
    <!-- Where the status line and the pager don't fit side by side, the pager goes under it. -->
    <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-8 py-2">
      <StatusLine :controller="controller" />
      <CommonBadge
        v-if="notEditable === 'readOnly'"
        variant="outline"
        :title="editDisabledReason ?? ''"
        data-testid="tableBrowser.readOnly"
      >
        <Lock class="size-3" />
        {{ t('tableBrowser.banner.readOnlyBadge') }}
      </CommonBadge>
      <TablePager :controller="controller" class="ml-auto" />
    </div>
    <ReviewDialog
      :open="review.open.value"
      :statements="review.review.value?.statements ?? []"
      :changes="changes"
      :warnings="warnings"
      :error="review.error.value"
      :dialect="dialectOf(shell.context.get('connection.engine'))"
      :labels="labelsOfReview"
      :loading="review.loading.value"
      :busy="review.busy.value"
      @commit="commit"
      @discard="discard"
      @cancel="review.close()"
    />
    <PendingDialog :controller="controller" />
    <PasteRowsHost :controller="controller" />
    <ReferencedByDialog :controller="controller" />
  </div>
</template>
