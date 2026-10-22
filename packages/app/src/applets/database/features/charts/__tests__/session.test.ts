import type { ChartSpec } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createChartSession } from '../composables/session';
import { mountChart, run, settle, until, type MountedChart } from './host';

// One query tab's chart (WP 5.15 plan §2.4, Task 5.1), on the mock core: which result it draws, the chart it draws
// (saved, fitted or suggested), chart.data with each change, the states, what it keeps in the tab, and the saved
// query's chart.

vi.setConfig({ testTimeout: 60_000 });

let mounted: MountedChart | null = null;
afterEach(() => {
  mounted?.app.unmount();
  mounted = null;
  vi.restoreAllMocks();
});

/** The core, counting chart.data calls and keeping their signals. */
function counting(core: CoreClient) {
  const calls: AbortSignal[] = [];
  const wrapped = new Proxy(core, {
    get(target, key) {
      if (key !== 'chart') return Reflect.get(target, key) as unknown;
      return {
        ...target.chart,
        data: (params: Parameters<CoreClient['chart']['data']>[0], options?: { signal?: AbortSignal }) => {
          calls.push(options?.signal ?? new AbortController().signal);
          return target.chart.data(params, options);
        },
      };
    },
  });
  return { core: wrapped, calls };
}

async function session(options: { state?: unknown } = {}) {
  mounted = await mountChart({ ...options, show: false });
  const { app, host } = mounted;
  const counted = counting(mounted.core);
  const chart = createChartSession({ ...app.shell.featureContext, core: counted.core }, host);
  return { ...mounted, chart, calls: counted.calls };
}

const orders = 'SELECT * FROM orders';

describe('the chart session', () => {
  it('waits for a result, then draws the suggested chart of the one it was opened from', async () => {
    const { chart, host, core } = await session();
    await settle(150);
    expect(chart.status.value).toBe('noResult');
    const result = await run(core, orders);
    host.results.value = [result];
    host.openedFrom.value = result.id;
    await until(() => chart.status.value === 'ready');
    expect(chart.spec.value).toEqual({ type: 'line', x: 'ordered_at', series: [{ column: 'total', aggregate: 'none' }] });
    expect(chart.data.value?.axis).toBe('time');
  });

  it('asks the core once for changes 100 ms apart or less, aborting the request before', async () => {
    const { chart, host, core, calls } = await session();
    // Big enough that each request is still reading when the next change comes.
    host.results.value = [await run(core, '-- mock:rows=100000\nSELECT 1')];
    await until(() => chart.status.value === 'ready');
    const before = calls.length;
    const bars = (aggregate: 'sum' | 'avg' | 'count'): ChartSpec => ({
      type: 'bar',
      x: 'active',
      series: [{ column: 'amount', aggregate }],
    });
    chart.setSpec(bars('sum'));
    chart.setSpec(bars('avg'));
    chart.setSpec(bars('count'));
    await until(() => chart.status.value === 'ready' && calls.length > before);
    await settle(200);
    expect(calls.length - before).toBe(1);
    chart.setSpec(bars('sum'));
    await until(() => calls.length - before === 2);
    chart.setSpec(bars('avg'));
    await until(() => calls.length - before === 3);
    expect(calls[before + 1]?.aborted).toBe(true);
  });

  it('keeps its chart in the tab, and reads it back in a new session; a malformed state is ignored', async () => {
    const { chart, host, core, app } = await session();
    host.results.value = [await run(core, orders)];
    await until(() => chart.status.value === 'ready');
    const bars: ChartSpec = { type: 'bar', x: 'status', series: [{ column: 'total', aggregate: 'sum' }] };
    chart.setSpec(bars);
    expect(host.written.at(-1)).toEqual({ version: 1, spec: bars, statementIndex: 0, show: 'chart' });
    chart.setShow('data');
    chart.dispose();
    const again = createChartSession(app.shell.featureContext, host);
    expect(again.spec.value).toEqual(bars);
    expect(again.state.value.show).toBe('data');
    again.dispose();
    const odd = createChartSession(app.shell.featureContext, { ...host, state: () => ({ version: 9 }) });
    expect(odd.state.value.spec).toBeNull();
    odd.dispose();
  });

  it('falls back to the suggestion, saying so, when the result lacks the chart’s columns', async () => {
    const { chart, host, core } = await session({
      state: { version: 1, spec: { type: 'line', x: 'gone', series: [{ column: 'total', aggregate: 'none' }] }, statementIndex: 0, show: 'chart' },
    });
    host.results.value = [await run(core, orders)];
    await until(() => chart.status.value === 'ready');
    expect(chart.spec.value?.x).toBe('ordered_at');
    expect(chart.notices.value.map((n) => n.kind)).toContain('columns');
  });

  it('says the result was closed, without an error', async () => {
    const { chart, host, core } = await session();
    const result = await run(core, orders);
    await core.results.close({ resultIds: [result.resultId] });
    host.results.value = [result];
    await until(() => chart.status.value === 'closed');
    expect(chart.error.value).toBeNull();
  });

  it('says when no column can be charted, and when there are no rows, without asking the core', async () => {
    const { chart, host, core, calls } = await session();
    const result = await run(core, orders);
    host.results.value = [{ ...result, columns: [{ name: 'doc', typeName: 'json', kind: 'json', nullable: true, source: null }] }];
    await until(() => chart.status.value === 'nothing');
    host.results.value = [{ ...result, rowCount: 0 }];
    await until(() => chart.status.value === 'noRows');
    expect(calls).toHaveLength(0);
  });

  it('aborts its request when disposed', async () => {
    const { chart, host, core, calls } = await session();
    host.results.value = [await run(core, '-- mock:rows=200000\nSELECT 1')];
    await until(() => calls.length > 0);
    chart.dispose();
    expect(calls.at(-1)?.aborted).toBe(true);
  });
});

describe('the saved query’s chart', () => {
  it('starts from the saved chart, saves a new one with the stored SQL, and a later save of the SQL keeps it', async () => {
    const { chart, host, core } = await session();
    const saved: ChartSpec = { type: 'bar', x: 'status', series: [{ column: 'total', aggregate: 'sum' }] };
    const query = await core.savedQueries.save({
      query: { name: 'Orders', sql: orders, folderId: null, connectionId: null, order: 0, meta: { chart: saved } },
    });
    host.savedQueryId.value = query.id;
    host.results.value = [await run(core, orders)];
    await until(() => chart.status.value === 'ready' && chart.spec.value?.type === 'bar');
    expect(chart.spec.value).toEqual(saved);
    expect(chart.canSave.value).toBe(false);

    const area: ChartSpec = { type: 'area', x: 'ordered_at', series: [{ column: 'total', aggregate: 'none' }] };
    chart.setSpec(area);
    expect(chart.canSave.value).toBe(true);
    expect(await chart.saveToQuery()).toBe(true);
    const stored = (await core.savedQueries.list()).queries.find((q) => q.id === query.id);
    expect(stored).toMatchObject({ sql: orders, meta: { chart: area } });
    expect(chart.canSave.value).toBe(false);

    await core.savedQueries.save({ query: { id: query.id, name: 'Orders', sql: 'SELECT 2', folderId: null, connectionId: null, order: 0 } });
    expect((await core.savedQueries.list()).queries.find((q) => q.id === query.id)?.meta).toEqual({ chart: area });
  });
});
