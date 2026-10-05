import type { CellValue, ResultInfo } from '@suite/contracts';
import type { GridColumn, RowSource } from '@suite/grid';
import type { CoreClient } from '@suite/rpc';
import { shallowRef } from 'vue';

// A RowSource backed by results.rows (spec 02 §9.4, WP 0.4 item 14): rows arrive in 1,000-row windows into an LRU
// cache of 50,000 rows; getRow answers synchronously from the cache; the next window in the scroll direction is
// prefetched; rowCount grows with query.resultProgress.

export const WINDOW_ROWS = 1000;
export const CACHE_ROWS = 50_000;

export interface ResultRowSource extends RowSource {
  /** Stops listening for progress and drops the cache. */
  dispose(): void;
}

/** Grid columns from result metadata; a repeated name gets `name#index` as its key. */
export function gridColumns(result: ResultInfo): GridColumn[] {
  const seen = new Map<string, number>();
  return result.columns.map((column, index) => {
    const count = seen.get(column.name) ?? 0;
    seen.set(column.name, count + 1);
    return {
      key: count === 0 ? column.name : `${column.name}#${index}`,
      name: column.name,
      typeName: column.typeName,
      kind: column.kind,
      nullable: column.nullable,
    };
  });
}

export function createResultRowSource(
  core: CoreClient,
  result: ResultInfo,
  options: { windowRows?: number; cacheRows?: number } = {},
): ResultRowSource {
  const windowRows = options.windowRows ?? WINDOW_ROWS;
  const maxWindows = Math.max(1, Math.floor((options.cacheRows ?? CACHE_ROWS) / windowRows));
  const columns = shallowRef(gridColumns(result));
  const rowCount = shallowRef(result.rowCount);
  const complete = shallowRef(result.complete);
  const version = shallowRef(0);
  /** Window index → rows, in least-recently-used order (a Map keeps insertion order). */
  const windows = new Map<number, CellValue[][]>();
  const inFlight = new Map<number, Promise<void>>();
  let lastStart = 0;
  let disposed = false;

  const touch = (index: number, rows: CellValue[][]): void => {
    windows.delete(index);
    windows.set(index, rows);
    while (windows.size > maxWindows) {
      const oldest = windows.keys().next().value;
      if (oldest === undefined) break;
      windows.delete(oldest);
    }
  };

  function fetchWindow(index: number): Promise<void> {
    if (windows.has(index) || index < 0 || index * windowRows >= rowCount.value) return Promise.resolve();
    const pending = inFlight.get(index);
    if (pending) return pending;
    const request = core.results
      .rows({ resultId: result.resultId, offset: index * windowRows, limit: windowRows })
      .then(({ rows }) => {
        if (disposed) return;
        // A partial tail that more rows have overtaken while it was in flight is stale: leave it uncached.
        if (rows.length === windowRows || index * windowRows + rows.length >= rowCount.value)
          touch(index, rows);
        version.value++;
      })
      .finally(() => inFlight.delete(index));
    inFlight.set(index, request);
    return request;
  }

  function setRowCount(count: number): void {
    if (count === rowCount.value) return;
    // The last window may have been fetched while still partial: refetch it when more rows arrive.
    const partial = Math.floor(rowCount.value / windowRows);
    if (windows.get(partial)?.length !== windowRows) windows.delete(partial);
    rowCount.value = count;
    version.value++;
  }

  const offProgress = core.on('query.resultProgress', ({ resultId, rowCount: count }) => {
    if (resultId === result.resultId) setRowCount(count);
  });
  const offFinished = core.on('query.statementFinished', ({ resultId }) => {
    if (resultId !== result.resultId) return;
    void core.results.info({ resultId }).then((info) => {
      if (disposed) return;
      setRowCount(info.rowCount);
      complete.value = info.complete;
    });
  });

  return {
    columns,
    rowCount,
    complete,
    version,
    getRow(index) {
      const window = Math.floor(index / windowRows);
      const rows = windows.get(window);
      if (!rows) return undefined;
      touch(window, rows);
      return rows[index - window * windowRows];
    },
    async ensureRange(start, end) {
      const first = Math.floor(Math.max(0, start) / windowRows);
      const last = Math.floor(Math.max(start, end - 1) / windowRows);
      const fetches: Promise<void>[] = [];
      for (let w = first; w <= last; w++) fetches.push(fetchWindow(w));
      // Prefetch one window further in the direction the view is moving.
      const ahead = start >= lastStart ? last + 1 : first - 1;
      lastStart = start;
      void fetchWindow(ahead).catch(() => undefined);
      await Promise.all(fetches);
    },
    dispose() {
      disposed = true;
      offProgress();
      offFinished();
      windows.clear();
    },
  };
}
