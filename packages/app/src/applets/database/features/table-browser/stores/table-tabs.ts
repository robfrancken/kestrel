import {
  isSuiteError,
  type CellValue,
  type FilterGroup,
  type FilterOperator,
  type SuiteError,
  type ResultInfo,
  type SortSpec,
  type TableStructure,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, markRaw, shallowReactive, shallowRef, type ComputedRef, type ShallowRef } from 'vue';

import {
  createEditCommit,
  createEditStore,
  createReview,
  type EditColumn,
  type EditCommit,
  type EditStore,
  type ReviewController,
} from '#app/shared/edits';
import { createResultRowSource, gridColumns, type ResultRowSource } from '#app/shared/grid/result-row-source';
import { useSettingsStore } from '#app/shell/stores/settings';
import type { FeatureContext } from '#app/shell/types';
import type { GridColumn } from '@suite/grid';

import { createColumns, decorateColumns, type ColumnsController } from '../composables/columns';
import { createEditing, type TableEditing } from '../composables/editing';
import { createTableForeignKeys, type TableForeignKeys } from '../composables/fk';
import {
  addQuickFilter,
  emptyFilter,
  newCondition,
  newGroup,
  newRawCondition,
  onlyEnabled,
} from '../composables/operators';
import { EDITABLE_KINDS, normalizePayload, plain, type TablePayload } from '../types';

// One controller per `table` tab (WP 2.2 items 1–3, 6–7): it owns the page's result and row source, the count, the
// table's structure and key, and the tab's staged edits. Only the active tab's component is mounted, so everything
// lives here, keyed by tab id, and survives switching tabs; it is disposed when the tab closes (spec 03 §6).

export type PendingChoice = 'commit' | 'discard' | 'cancel';

export type NotEditable = 'noKey' | 'readOnly' | 'notTable' | 'asyncMutations' | 'loading' | null;

export interface TableTabController {
  readonly tabId: string;
  readonly payload: ShallowRef<TablePayload>;
  readonly result: ShallowRef<ResultInfo | null>;
  readonly source: ShallowRef<ResultRowSource | null>;
  /** The SQL table.page reported for the page shown. */
  readonly sql: ShallowRef<string>;
  readonly elapsedMs: ShallowRef<number | null>;
  readonly count: ShallowRef<{ count: number; exact: boolean } | null>;
  readonly counting: ShallowRef<boolean>;
  readonly loading: ShallowRef<boolean>;
  readonly error: ShallowRef<SuiteError | null>;
  readonly structure: ShallowRef<TableStructure | null>;
  readonly keyColumns: ShallowRef<string[] | null>;
  readonly page: ComputedRef<number>;
  readonly pageSize: ComputedRef<number>;
  /** Pages, from the count (estimated or exact); null before a count. */
  readonly pageCount: ComputedRef<number | null>;
  readonly hasNext: ComputedRef<boolean>;
  /** Why the rows can't be edited, or null. */
  readonly notEditable: ComputedRef<NotEditable>;
  /** The page's columns with what the structure knows, in result order. */
  readonly gridColumns: ComputedRef<GridColumn[]>;
  readonly columns: ColumnsController;
  readonly editing: TableEditing;
  /** Foreign keys: the picker's lookups and the keys that point at this table (database 1.x §3). */
  readonly foreignKeys: TableForeignKeys;
  readonly edits: EditStore;
  readonly commit: EditCommit;
  readonly review: ReviewController;
  /** Set while the tab asks what to do with pending changes; the tab component shows it. */
  readonly pendingPrompt: ShallowRef<((choice: PendingChoice) => void) | null>;
  /** The clipboard text while "Paste as new rows" shows its preview (database 1.x §4.1); the tab component shows it. */
  readonly pastePrompt: ShallowRef<string | null>;
  load(): Promise<void>;
  refresh(): Promise<void>;
  setPage(page: number): Promise<void>;
  setPageSize(size: number): Promise<void>;
  setSort(sort: SortSpec[]): Promise<void>;
  setFilters(filters: FilterGroup | null): Promise<void>;
  setFiltersOpen(open: boolean): void;
  /** The filter bar's working copy; applied filters are in the payload. */
  readonly filterDraft: ShallowRef<FilterGroup>;
  /** A condition whose value input should take focus (header filter, new condition). */
  readonly focusRequest: ShallowRef<string | null>;
  clearFocusRequest(): void;
  /** The SQL table.sql returned for the draft ("Show SQL"); '' until asked. */
  readonly sqlPreview: ShallowRef<string>;
  /** Changes the draft through a mutable copy. */
  updateDraft(change: (draft: FilterGroup) => void): void;
  /** Adds a condition on `column` (default: the first column) to `groupId` (default: the root). */
  addCondition(column?: string, groupId?: string): string | null;
  addGroup(groupId?: string): void;
  addRaw(groupId?: string): void;
  /** Applies the draft as it is. */
  applyDraft(): Promise<void>;
  /** Applies only one condition of the draft (the others are kept, disabled). */
  applyOne(id: string): Promise<void>;
  previewSql(): Promise<void>;
  /** The header's filter button: open the bar with a new condition on `column`, focused. */
  headerFilter(column: string): void;
  /** "Filter where column = value" and friends: ANDs a condition into the applied filters. */
  quickFilter(column: string, operator: FilterOperator, value: CellValue | CellValue[] | null): Promise<void>;
  countExactly(): Promise<void>;
  lastPage(): Promise<void>;
  /** With pending changes: asks to commit, discard or cancel. Resolves true when the caller may go on. */
  settlePending(): Promise<boolean>;
  dispose(): void;
}

const asSuiteError = (cause: unknown): SuiteError =>
  isSuiteError(cause)
    ? cause
    : { code: 'INTERNAL', message: cause instanceof Error ? cause.message : String(cause), retryable: false };

export function createTableTab(ctx: FeatureContext, tabId: string, initial: unknown): TableTabController {
  const settings = useSettingsStore();
  const payload = shallowRef<TablePayload>(normalizePayload(initial));
  const result = shallowRef<ResultInfo | null>(null);
  const source = shallowRef<ResultRowSource | null>(null);
  const sql = shallowRef('');
  const elapsedMs = shallowRef<number | null>(null);
  const count = shallowRef<{ count: number; exact: boolean } | null>(null);
  const counting = shallowRef(false);
  const loading = shallowRef(false);
  const error = shallowRef<SuiteError | null>(null);
  const structure = shallowRef<TableStructure | null>(null);
  const keyColumns = shallowRef<string[] | null>(null);
  const keyLoaded = shallowRef(false);
  const pendingPrompt = shallowRef<((choice: PendingChoice) => void) | null>(null);
  const pastePrompt = shallowRef<string | null>(null);
  const filterDraft = shallowRef<FilterGroup>(
    payload.value.filters ? plain(payload.value.filters) : emptyFilter(),
  );
  const focusRequest = shallowRef<string | null>(null);
  const sqlPreview = shallowRef('');
  let disposed = false;
  let loads = 0;
  let counts = 0;

  const ref = () => payload.value.ref;
  const page = computed(() => payload.value.page);
  const pageSize = computed(() => payload.value.pageSize ?? settings.get('grid.pageSize'));
  const pageCount = computed(() =>
    count.value === null ? null : Math.max(1, Math.ceil(count.value.count / pageSize.value)),
  );
  const hasNext = computed(() => {
    const shown = result.value?.rowCount ?? 0;
    if (shown < pageSize.value) return false;
    if (count.value?.exact) return (page.value + 1) * pageSize.value < count.value.count;
    return true;
  });
  const notEditable = computed<NotEditable>(() => {
    if (!EDITABLE_KINDS.has(ref().kind)) return 'notTable';
    // An engine that runs updates and deletes later (WP 5.5: ClickHouse) offers no row edits at all.
    if (ctx.context.get('connection.capabilities')?.rowEdits === false) return 'asyncMutations';
    if (ctx.context.get('safety.level') === 'readOnly') return 'readOnly';
    if (!keyLoaded.value) return 'loading';
    return keyColumns.value && keyColumns.value.length > 0 ? null : 'noKey';
  });

  const editColumns = computed<EditColumn[]>(() => {
    const info = result.value;
    if (!info) return [];
    const defs = new Map((structure.value?.columns ?? []).map((c) => [c.name, c]));
    return gridColumns(info).map((column) => {
      const def = defs.get(column.name);
      return {
        key: column.key,
        name: column.name,
        kind: column.kind,
        typeName: column.typeName,
        nullable: def ? def.nullable : (column.nullable ?? null),
        editable: def ? def.generated === null : true,
        hasDefault: def ? def.default !== null || def.identity !== null : false,
        autoIncrement: def?.autoIncrement ?? false,
        enumValues: def?.enumValues ?? null,
      };
    });
  });

  const gridColumnsRef = computed(() =>
    result.value ? decorateColumns(result.value, structure.value, notEditable.value === null) : [],
  );
  const columns = createColumns(
    ctx,
    () => plain(ref()),
    () => gridColumnsRef.value,
    () => source.value,
  );

  const edits = createEditStore({
    columns: () => editColumns.value,
    rowCount: () => source.value?.rowCount.value ?? 0,
    row: (index) => source.value?.getRow(index),
  });
  const commit = createEditCommit({ core: ctx.core, services: ctx.services }, edits, () => ({
    ref: plain(ref()),
    keyColumns: keyColumns.value ?? [],
  }));
  const review = createReview(commit);

  function save(patch: Partial<TablePayload>): void {
    payload.value = { ...payload.value, ...patch };
    if (!disposed) ctx.tabs.update(tabId, { payload: plain(payload.value) });
  }

  async function loadMeta(): Promise<void> {
    const target = plain(ref());
    const [table, key] = await Promise.all([
      ctx.core.schema.table({ ref: target }).catch(() => null),
      EDITABLE_KINDS.has(target.kind)
        ? ctx.core.table.key({ ref: target }).catch(() => ({ keyColumns: null, reason: 'noKey' as const }))
        : Promise.resolve({ keyColumns: null, reason: 'noKey' as const }),
    ]);
    if (disposed) return;
    structure.value = table ? markRaw(table) : null;
    keyColumns.value = key.keyColumns;
    keyLoaded.value = true;
  }

  async function loadCount(mode: 'estimate' | 'exact'): Promise<void> {
    const mine = ++counts;
    counting.value = true;
    try {
      const counted = await ctx.core.table.count({
        ref: plain(ref()),
        filters: plain(payload.value.filters),
        mode,
      });
      if (mine === counts && !disposed) count.value = counted;
    } catch {
      if (mine === counts && !disposed && mode === 'estimate') count.value = null;
    } finally {
      if (mine === counts) counting.value = false;
    }
  }

  async function loadPage(): Promise<void> {
    const mine = ++loads;
    loading.value = true;
    error.value = null;
    const started = performance.now();
    try {
      const { result: info, sql: ran } = await ctx.core.table.page({
        ref: plain(ref()),
        filters: plain(payload.value.filters),
        sort: plain(payload.value.sort),
        offset: payload.value.page * pageSize.value,
        limit: pageSize.value,
      });
      if (mine !== loads || disposed) {
        void ctx.core.results.close({ resultIds: [info.resultId] }).catch(() => undefined);
        return;
      }
      const previous = result.value;
      const previousSource = source.value;
      // Staged edits are row indexes into the page they were made on.
      edits.discard();
      review.close();
      pastePrompt.value = null;
      result.value = markRaw(info);
      source.value = markRaw(createResultRowSource(ctx.core, info));
      sql.value = ran;
      elapsedMs.value = Math.round(performance.now() - started);
      previousSource?.dispose();
      if (previous) void ctx.core.results.close({ resultIds: [previous.resultId] }).catch(() => undefined);
      // A short page is the last one, so it gives the exact total; it beats any estimate still on its way.
      if (info.rowCount === 0 && payload.value.page > 0) {
        // Past the end (the estimate overshot, or the table shrank): only an exact count says where it ends.
        void loadCount('exact');
        return;
      }
      if (info.rowCount < pageSize.value) {
        counts++;
        counting.value = false;
        count.value = { count: payload.value.page * pageSize.value + info.rowCount, exact: true };
        return;
      }
      // A full page where the estimate says the table ends: only an exact count tells whether more pages follow.
      const estimate = count.value;
      if (
        estimate &&
        !estimate.exact &&
        info.rowCount === pageSize.value &&
        (payload.value.page + 1) * pageSize.value >= estimate.count
      )
        void loadCount('exact');
    } catch (cause) {
      if (mine === loads && !disposed) error.value = asSuiteError(cause);
    } finally {
      if (mine === loads) loading.value = false;
    }
  }

  async function settlePending(): Promise<boolean> {
    if (!edits.hasChanges()) return true;
    // The prompt lives in the tab's component: bring the tab forward so it shows.
    const tab = ctx.tabs.find((t) => t.id === tabId);
    if (tab && ctx.tabs.active()?.id !== tabId) ctx.tabs.open(tab, { replaceId: tabId, activate: true });
    const choice = await new Promise<PendingChoice>((resolve) => {
      pendingPrompt.value = (picked) => {
        pendingPrompt.value = null;
        resolve(picked);
      };
    });
    if (choice === 'discard') {
      edits.discard();
      return true;
    }
    if (choice === 'commit') void review.start();
    return false;
  }

  async function requery(patch: Partial<TablePayload>, recount: boolean): Promise<void> {
    // Nothing staged: start at once, so the page is marked loading (and read-only) from the first moment.
    if (edits.hasChanges() && !(await settlePending())) return;
    save(patch);
    if ('filters' in patch) filterDraft.value = patch.filters ? plain(patch.filters) : emptyFilter();
    await Promise.all([loadPage(), recount ? loadCount('estimate') : Promise.resolve()]);
  }

  const controller: TableTabController = {
    tabId,
    payload,
    result,
    source,
    sql,
    elapsedMs,
    count,
    counting,
    loading,
    error,
    structure,
    keyColumns,
    page,
    pageSize,
    pageCount,
    hasNext,
    notEditable,
    gridColumns: gridColumnsRef,
    columns,
    get editing() {
      return editing;
    },
    get foreignKeys() {
      return foreignKeys;
    },
    edits,
    commit,
    review,
    pendingPrompt,
    pastePrompt,
    async load() {
      await Promise.all([loadMeta(), columns.load(), loadPage(), loadCount('estimate')]);
    },
    refresh: () => requery({}, true),
    setPage: (next) => requery({ page: Math.max(0, Math.floor(next)) }, false),
    setPageSize: (size) => requery({ pageSize: size, page: 0 }, false),
    setSort: (sort) => requery({ sort: plain(sort), page: 0 }, false),
    setFilters: (filters) => requery({ filters: plain(filters), page: 0 }, true),
    setFiltersOpen(open) {
      save({ filtersOpen: open });
    },
    filterDraft,
    focusRequest,
    clearFocusRequest() {
      focusRequest.value = null;
    },
    sqlPreview,
    updateDraft(change) {
      const draft = plain(filterDraft.value);
      change(draft);
      filterDraft.value = draft;
    },
    addCondition(column, groupId) {
      const columns = result.value?.columns ?? [];
      const target = columns.find((c) => c.name === column) ?? columns[0];
      if (!target) return null;
      const condition = newCondition(target.name, target.kind);
      controller.updateDraft((draft) => {
        const group = groupId ? findGroup(draft, groupId) : draft;
        (group ?? draft).items.push(condition);
      });
      focusRequest.value = condition.id;
      return condition.id;
    },
    addGroup(groupId) {
      const group = newGroup();
      const columns = result.value?.columns ?? [];
      const first = columns[0];
      if (first) group.items.push(newCondition(first.name, first.kind));
      controller.updateDraft((draft) => (findGroup(draft, groupId ?? draft.id) ?? draft).items.push(group));
    },
    addRaw(groupId) {
      const raw = newRawCondition();
      controller.updateDraft((draft) => (findGroup(draft, groupId ?? draft.id) ?? draft).items.push(raw));
      focusRequest.value = raw.id;
    },
    applyDraft: () => controller.setFilters(filterDraft.value.items.length > 0 ? filterDraft.value : null),
    async applyOne(id) {
      controller.updateDraft((draft) => Object.assign(draft, onlyEnabled(draft, id)));
      await controller.applyDraft();
    },
    async previewSql() {
      const { sql: preview } = await ctx.core.table.sql({
        ref: plain(ref()),
        filters: filterDraft.value.items.length > 0 ? plain(filterDraft.value) : null,
        sort: plain(payload.value.sort),
        offset: payload.value.page * pageSize.value,
        limit: pageSize.value,
      });
      sqlPreview.value = preview;
    },
    headerFilter(column) {
      if (!payload.value.filtersOpen) save({ filtersOpen: true });
      controller.addCondition(column);
    },
    quickFilter(column, operator, value) {
      if (!payload.value.filtersOpen) save({ filtersOpen: true });
      return controller.setFilters(addQuickFilter(payload.value.filters, column, operator, value));
    },
    countExactly: () => loadCount('exact'),
    async lastPage() {
      if (!count.value?.exact) await loadCount('exact');
      const pages = pageCount.value;
      if (pages !== null) await controller.setPage(pages - 1);
    },
    settlePending,
    dispose() {
      disposed = true;
      foreignKeys.dispose();
      pendingPrompt.value?.('cancel');
      source.value?.dispose();
      const last = result.value;
      if (last) void ctx.core.results.close({ resultIds: [last.resultId] }).catch(() => undefined);
    },
  };
  const editing = createEditing(ctx, controller);
  const foreignKeys = createTableForeignKeys(ctx, controller);
  return controller;
}

function findGroup(root: FilterGroup, id: string): FilterGroup | null {
  if (root.id === id) return root;
  for (const item of root.items)
    if (item.type === 'group') {
      const found = findGroup(item, id);
      if (found) return found;
    }
  return null;
}

export const useTableBrowserStore = defineStore('tableBrowser', () => {
  let feature: FeatureContext | null = null;
  // Reactive, so a tab's status (its unsaved count) follows a controller created after it was first read.
  const controllers = shallowReactive(new Map<string, TableTabController>());

  return {
    bind(ctx: FeatureContext): () => void {
      feature = ctx;
      return () => {
        for (const controller of controllers.values()) controller.dispose();
        controllers.clear();
        feature = null;
      };
    },
    context(): FeatureContext | null {
      return feature;
    },
    controller(tabId: string): TableTabController | undefined {
      return controllers.get(tabId);
    },
    /** The tab's controller, created (and loading) on first use. */
    ensure(tabId: string, payload: unknown): TableTabController {
      let found = controllers.get(tabId);
      if (!found) {
        if (!feature) throw new Error('The table browser feature is not set up');
        found = markRaw(createTableTab(feature, tabId, payload));
        controllers.set(tabId, found);
        void found.load();
      }
      return found;
    },
    dispose(tabId: string): void {
      controllers.get(tabId)?.dispose();
      controllers.delete(tabId);
    },
    all(): TableTabController[] {
      return [...controllers.values()];
    },
  };
});
