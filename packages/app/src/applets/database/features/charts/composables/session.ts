import { isSuiteError, type ChartData, type ChartSpec, type SuiteError } from '@suite/contracts';
import { computed, effectScope, markRaw, shallowRef, watch, type ComputedRef, type ShallowRef } from 'vue';

import { plain } from '#app/shell/stores/workspace';
import type { FeatureContext, ResultViewHost, ResultViewSource } from '#app/shell/types';
import { fitSpec } from '../model/fit';
import { pickSource } from '../model/source';
import { suggestChart } from '../model/suggest';
import { readViewState, type ChartViewState } from '../types';
import { noticesOf, type ChartNotice } from './notices';

// One query tab's chart (WP 5.15 plan §2.4, §2.7): which result it draws, the chart it draws (its own, the saved
// query's, or the suggestion, fitted to the result's columns), the core's points for it, and what it keeps in the tab.
// A change asks the core 100 ms after the last one, aborting the request before (spec 03 §12).

export type ChartStatus =
  | 'noResult'
  | 'waiting'
  | 'nothing'
  | 'noRows'
  | 'loading'
  | 'ready'
  | 'cancelled'
  | 'closed'
  | 'failed';

/** Where the screen drew the plot: its size and locale, which the image exports draw it at too. */
export interface ChartDrawn {
  size: { width: number; height: number };
  locale: string;
}

export interface ChartSession {
  readonly status: ShallowRef<ChartStatus>;
  readonly source: ComputedRef<ResultViewSource | null>;
  readonly results: ComputedRef<readonly ResultViewSource[]>;
  /** The chart drawn: the tab's own, else the saved query's, fitted to the result, else the suggestion. */
  readonly spec: ComputedRef<ChartSpec | null>;
  /** markRaw: up to 50,000 points. */
  readonly data: ShallowRef<ChartData | null>;
  readonly notices: ComputedRef<ChartNotice[]>;
  readonly error: ShallowRef<SuiteError | null>;
  readonly state: ShallowRef<ChartViewState>;
  /** The tab edits a saved query whose chart isn't this one. */
  readonly canSave: ComputedRef<boolean>;
  /** Where the plot was last drawn; null until it has shown (the view sets it). */
  readonly drawn: ShallowRef<ChartDrawn | null>;
  setSpec(spec: ChartSpec): void;
  /** Back to the suggestion. */
  suggest(): void;
  setSource(resultId: string): void;
  setShow(show: ChartViewState['show']): void;
  retry(): void;
  cancel(): void;
  /** Writes the chart to the saved query's `meta.chart`, with the query as stored. */
  saveToQuery(): Promise<boolean>;
  /** Closes the Chart sub-tab (the query tab drops its state). */
  close(): void;
  /** Aborts; nothing is asked or written afterwards. */
  dispose(): void;
}

export const DEBOUNCE_MS = 100;

const same = (a: ChartSpec | null, b: ChartSpec | null): boolean => JSON.stringify(a) === JSON.stringify(b);

export function createChartSession(ctx: Pick<FeatureContext, 'core' | 'toasts' | 'i18n'>, host: ResultViewHost): ChartSession {
  const scope = effectScope(true);
  const state = shallowRef<ChartViewState>(readViewState(host.state()));
  const picked = shallowRef<string | null>(null);
  const savedSpec = shallowRef<ChartSpec | null>(null);
  const status = shallowRef<ChartStatus>('noResult');
  const data = shallowRef<ChartData | null>(null);
  const error = shallowRef<SuiteError | null>(null);
  const attempt = shallowRef(0);
  let request: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const write = (patch: Partial<ChartViewState>): void => {
    state.value = { ...state.value, ...patch };
    if (!disposed) host.setState(plain(state.value));
  };

  const results = computed(() => host.results.value);
  const source = computed(() => pickSource(results.value, picked.value ?? host.openedFrom.value, state.value.statementIndex));
  const fitted = computed(() => {
    const columns = source.value?.columns ?? [];
    const wanted = state.value.spec ?? savedSpec.value;
    const fit = wanted ? fitSpec(wanted, columns) : null;
    return { spec: fit ?? (source.value ? suggestChart(columns) : null), changed: wanted !== null && fit === null };
  });
  const spec = computed(() => fitted.value.spec);
  const notices = computed(() =>
    noticesOf({ data: status.value === 'ready' ? data.value : null, source: source.value, columnsChanged: fitted.value.changed }),
  );
  const canSave = computed(() => host.savedQueryId.value !== null && spec.value !== null && !same(spec.value, savedSpec.value));

  const stop = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    request?.abort();
    request = null;
  };

  async function load(target: ResultViewSource, chart: ChartSpec): Promise<void> {
    const controller = new AbortController();
    request = controller;
    status.value = 'loading';
    error.value = null;
    try {
      const answer = await ctx.core.chart.data({ resultId: target.resultId, chart: plain(chart) }, { signal: controller.signal });
      if (controller.signal.aborted) return;
      performance.mark('charts.data');
      data.value = markRaw(answer);
      status.value = 'ready';
    } catch (cause) {
      if (controller.signal.aborted) return;
      data.value = null;
      if (isSuiteError(cause) && cause.code === 'NOT_FOUND') status.value = 'closed';
      else {
        error.value = isSuiteError(cause) ? cause : { code: 'INTERNAL', message: String(cause), retryable: false };
        status.value = 'failed';
      }
    } finally {
      if (request === controller) request = null;
    }
  }

  scope.run(() => {
    // The statement the chart follows after a run: the result it draws now.
    watch(source, (current) => {
      if (current && !current.pinned && current.statementIndex !== state.value.statementIndex)
        write({ statementIndex: current.statementIndex });
    });
    watch(
      [source, spec, attempt],
      ([current, chart]) => {
        stop();
        if (disposed) return;
        data.value = null;
        if (!current) return void (status.value = 'noResult');
        if (!current.complete) return void (status.value = 'waiting');
        if (!chart) return void (status.value = 'nothing');
        if (current.rowCount === 0) return void (status.value = 'noRows');
        status.value = 'loading';
        timer = setTimeout(() => {
          timer = null;
          void load(current, chart);
        }, DEBOUNCE_MS);
      },
      { immediate: true },
    );
    // The saved query's chart: the start when the tab has none of its own, and what Save chart compares with.
    watch(
      host.savedQueryId,
      (id) => {
        savedSpec.value = null;
        if (id === null) return;
        void ctx.core.savedQueries
          .list()
          .then(({ queries }) => {
            if (!disposed && host.savedQueryId.value === id)
              savedSpec.value = queries.find((q) => q.id === id)?.meta?.chart ?? null;
          })
          .catch(() => undefined);
      },
      { immediate: true },
    );
  });

  return {
    status,
    source,
    results,
    spec,
    data,
    notices,
    error,
    state,
    canSave,
    drawn: shallowRef<ChartDrawn | null>(null),
    setSpec: (chart) => write({ spec: plain(chart) }),
    suggest: () => write({ spec: null }),
    setSource(resultId) {
      picked.value = resultId;
    },
    setShow: (show) => write({ show }),
    retry: () => void (attempt.value += 1),
    cancel() {
      stop();
      if (status.value === 'loading') status.value = 'cancelled';
    },
    async saveToQuery() {
      const id = host.savedQueryId.value;
      const chart = spec.value;
      if (id === null || chart === null) return false;
      try {
        const query = (await ctx.core.savedQueries.list()).queries.find((q) => q.id === id);
        if (!query) return false;
        const { name, sql, folderId, connectionId, order, meta } = query;
        // The query as stored: unsaved SQL in the editor stays unsaved.
        await ctx.core.savedQueries.save({
          query: { id, name, sql, folderId, connectionId, order, meta: { ...meta, chart: plain(chart) } },
        });
        savedSpec.value = chart;
        ctx.toasts.show({ kind: 'success', title: ctx.i18n.t('charts.save.saved', { name }) });
        return true;
      } catch {
        ctx.toasts.show({ kind: 'error', title: ctx.i18n.t('charts.save.failed') });
        return false;
      }
    },
    close: () => host.close(),
    dispose() {
      disposed = true;
      stop();
      scope.stop();
    },
  };
}
