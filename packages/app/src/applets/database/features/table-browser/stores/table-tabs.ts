import {
  isFtError,
  type FilterGroup,
  type FtError,
  type ResultInfo,
  type SortSpec,
  type TableStructure,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, markRaw, shallowRef, type ComputedRef, type ShallowRef } from 'vue';

import {
  createEditCommit,
  createEditStore,
  createReview,
  type EditColumn,
  type EditCommit,
  type EditStore,
  type ReviewController,
} from '../../../../../shared/edits';
import {
  createResultRowSource,
  gridColumns,
  type ResultRowSource,
} from '../../../../../shared/grid/result-row-source';
import { useSettingsStore } from '../../../../../shell/stores/settings';
import type { FeatureContext } from '../../../../../shell/types';
import { EDITABLE_KINDS, normalizePayload, plain, type TablePayload } from '../types';

// One controller per `table` tab (WP 2.2 items 1–3, 6–7): it owns the page's result and row source, the count, the
// table's structure and key, and the tab's staged edits. Only the active tab's component is mounted, so everything
// lives here, keyed by tab id, and survives switching tabs; it is disposed when the tab closes (spec 03 §6).

export type PendingChoice = 'commit' | 'discard' | 'cancel';

export type NotEditable = 'noKey' | 'readOnly' | 'notTable' | 'loading' | null;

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
  readonly error: ShallowRef<FtError | null>;
  readonly structure: ShallowRef<TableStructure | null>;
  readonly keyColumns: ShallowRef<string[] | null>;
  readonly page: ComputedRef<number>;
  readonly pageSize: ComputedRef<number>;
  /** Pages, from the count (estimated or exact); null before a count. */
  readonly pageCount: ComputedRef<number | null>;
  readonly hasNext: ComputedRef<boolean>;
  /** Why the rows can't be edited, or null. */
  readonly notEditable: ComputedRef<NotEditable>;
  readonly edits: EditStore;
  readonly commit: EditCommit;
  readonly review: ReviewController;
  /** Set while the tab asks what to do with pending changes; the tab component shows it. */
  readonly pendingPrompt: ShallowRef<((choice: PendingChoice) => void) | null>;
  load(): Promise<void>;
  refresh(): Promise<void>;
  setPage(page: number): Promise<void>;
  setPageSize(size: number): Promise<void>;
  setSort(sort: SortSpec[]): Promise<void>;
  setFilters(filters: FilterGroup | null): Promise<void>;
  setFiltersOpen(open: boolean): void;
  countExactly(): Promise<void>;
  lastPage(): Promise<void>;
  /** With pending changes: asks to commit, discard or cancel. Resolves true when the caller may go on. */
  settlePending(): Promise<boolean>;
  dispose(): void;
}

const asFtError = (cause: unknown): FtError =>
  isFtError(cause)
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
  const error = shallowRef<FtError | null>(null);
  const structure = shallowRef<TableStructure | null>(null);
  const keyColumns = shallowRef<string[] | null>(null);
  const keyLoaded = shallowRef(false);
  const pendingPrompt = shallowRef<((choice: PendingChoice) => void) | null>(null);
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
      result.value = markRaw(info);
      source.value = markRaw(createResultRowSource(ctx.core, info));
      sql.value = ran;
      elapsedMs.value = Math.round(performance.now() - started);
      previousSource?.dispose();
      if (previous) void ctx.core.results.close({ resultIds: [previous.resultId] }).catch(() => undefined);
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
      if (mine === loads && !disposed) error.value = asFtError(cause);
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
    if (!(await settlePending())) return;
    save(patch);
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
    edits,
    commit,
    review,
    pendingPrompt,
    async load() {
      await Promise.all([loadMeta(), loadPage(), loadCount('estimate')]);
    },
    refresh: () => requery({}, true),
    setPage: (next) => requery({ page: Math.max(0, Math.floor(next)) }, false),
    setPageSize: (size) => requery({ pageSize: size, page: 0 }, false),
    setSort: (sort) => requery({ sort: plain(sort), page: 0 }, false),
    setFilters: (filters) => requery({ filters: plain(filters), page: 0 }, true),
    setFiltersOpen(open) {
      save({ filtersOpen: open });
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
      pendingPrompt.value?.('cancel');
      source.value?.dispose();
      const last = result.value;
      if (last) void ctx.core.results.close({ resultIds: [last.resultId] }).catch(() => undefined);
    },
  };
  return controller;
}

export const useTableBrowserStore = defineStore('tableBrowser', () => {
  let feature: FeatureContext | null = null;
  const controllers = new Map<string, TableTabController>();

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
