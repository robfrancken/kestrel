import type { ResultInfo, SortSpec } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { computed, markRaw, shallowRef, type ComputedRef, type ShallowRef } from 'vue';

import { createResultRowSource, type ResultRowSource } from '../../../../../shared/grid/result-row-source';
import type { ResultEntry } from './run-events';

// Local sort and quick filter of one result (WP 2.3 item 4, SQL-14). Both go through results.view, which needs the
// source result complete; while it streams they are unavailable. The derived result replaces what the grid shows,
// and the previous derived result is closed.

export const FILTER_DEBOUNCE_MS = 100;

export interface ResultView {
  readonly entry: ResultEntry;
  readonly sort: ShallowRef<SortSpec[]>;
  readonly filterText: ShallowRef<string>;
  /** What the grid shows: the result itself, or the derived one. */
  readonly info: ShallowRef<ResultInfo>;
  readonly source: ShallowRef<ResultRowSource>;
  /** Whether the source result has every row (sort and filter need that). */
  readonly complete: ComputedRef<boolean>;
  setSort(sort: SortSpec[]): void;
  setFilter(text: string): void;
  dispose(): void;
}

export function createResultView(core: CoreClient, entry: ResultEntry): ResultView {
  const sort = shallowRef<SortSpec[]>([]);
  const filterText = shallowRef('');
  const info = shallowRef<ResultInfo>(entry.info);
  const source = shallowRef<ResultRowSource>(entry.source);
  const complete = computed(() => entry.source.complete.value);
  let derived: ResultRowSource | null = null;
  let derivedId: string | null = null;
  let sequence = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const dropDerived = (): void => {
    derived?.dispose();
    if (derivedId !== null) void core.results.close({ resultIds: [derivedId] }).catch(() => undefined);
    derived = null;
    derivedId = null;
  };

  async function apply(): Promise<void> {
    if (!complete.value) return;
    const mine = ++sequence;
    const text = filterText.value.trim();
    if (sort.value.length === 0 && text === '') {
      dropDerived();
      info.value = entry.info;
      source.value = entry.source;
      return;
    }
    const next = await core.results.view({
      resultId: entry.info.resultId,
      sort: sort.value,
      filterText: text === '' ? null : text,
    });
    if (disposed || mine !== sequence) {
      void core.results.close({ resultIds: [next.resultId] }).catch(() => undefined);
      return;
    }
    dropDerived();
    derivedId = next.resultId;
    derived = markRaw(createResultRowSource(core, next));
    info.value = next;
    source.value = derived;
  }

  return {
    entry,
    sort,
    filterText,
    info,
    source,
    complete,
    setSort(value) {
      if (!complete.value) return;
      sort.value = value;
      void apply().catch(() => undefined);
    },
    setFilter(value) {
      if (!complete.value) return;
      filterText.value = value;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => void apply().catch(() => undefined), FILTER_DEBOUNCE_MS);
    },
    dispose() {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      dropDerived();
    },
  };
}
