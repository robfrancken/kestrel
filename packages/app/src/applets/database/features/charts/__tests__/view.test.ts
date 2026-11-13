import type { ChartSpec } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { byTestId } from '#app/shell/__tests__/harness';
import type { ChartSession } from '../composables/session';
import { useChartsStore } from '../stores/charts';
import { mountChart, run, settle, until, type MountedChart } from './host';
import { inert, reasonOf } from '#app/shell/__tests__/tooltip';

// The Chart sub-tab on the mock core (WP 5.15 plan §2.5–§2.7, Task 5.2): its states, the settings, the plot drawn as
// SVG with text as text, the keyboard's cursor and its live region, and the data table.

vi.setConfig({ testTimeout: 60_000 });

const HOSTILE = '</text><script>x</script>';
let mounted: MountedChart | null = null;
afterEach(() => {
  mounted?.app.unmount();
  mounted = null;
  vi.restoreAllMocks();
});

/** The chart of `sql` in the view, ready; `spec` replaces the suggestion. */
async function chartOf(sql: string, spec?: ChartSpec): Promise<{ chart: ChartSession } & MountedChart> {
  mounted = await mountChart();
  const { host, core } = mounted;
  const result = await run(core, sql);
  host.results.value = [result];
  host.openedFrom.value = result.id;
  await until(() => useChartsStore().get(host.tabId) !== null);
  const chart = useChartsStore().get(host.tabId) as ChartSession;
  if (spec) {
    await until(() => chart.status.value === 'ready');
    const before = chart.data.value;
    chart.setSpec(spec);
    await until(() => chart.status.value === 'ready' && chart.data.value !== before);
  }
  await until(() => chart.status.value === 'ready' && byTestId('charts.plot') !== null);
  await settle(20);
  return { chart, ...mounted };
}

const plot = () => byTestId('charts.plot') as unknown as SVGSVGElement;
const EXPORTS = ['charts.export.svg', 'charts.export.png', 'charts.copy.image', 'charts.copy.data'];
/** Opens a Reka dropdown menu: they open on pointerdown, not click. */
const openMenu = async (id: string) => {
  const trigger = byTestId(id) as HTMLElement;
  trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
  trigger.click();
  await settle(20);
};
const press = async (key: string) => {
  plot().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  await settle(200);
};
const click = async (id: string) => {
  byTestId(id)?.click();
  await settle(20);
};
const select = async (id: string, value: string) => {
  const el = byTestId(id) as HTMLSelectElement | null;
  if (!el) throw new Error(`no ${id}`);
  el.value = value;
  el.dispatchEvent(new Event('change', { bubbles: true }));
  await settle(20);
};
const options = (id: string) =>
  [...((byTestId(id) as HTMLSelectElement | null)?.options ?? [])].map((o) => o.value);

describe('the states', () => {
  it('asks for a run before there is a result, and says when nothing can be charted', async () => {
    mounted = await mountChart();
    await until(() => byTestId('charts.empty') !== null);
    expect(byTestId('charts.empty')?.textContent).toContain('Run the query to chart its result.');
    const { host, core } = mounted;
    const result = await run(core, 'SELECT * FROM orders');
    host.results.value = [
      { ...result, columns: [{ name: 'doc', typeName: 'json', kind: 'json', nullable: true, source: null }] },
    ];
    await until(() => byTestId('charts.nothing') !== null);
    host.results.value = [{ ...result, rowCount: 0 }];
    await until(() => byTestId('charts.noRows') !== null);
  });

  it('shows progress with Cancel while reading, and Retry after cancelling', async () => {
    mounted = await mountChart();
    const { host, core } = mounted;
    host.results.value = [await run(core, '-- mock:rows=300000\nSELECT 1')];
    await until(() => byTestId('charts.progress.cancel') !== null);
    expect(byTestId('charts.progress')?.textContent).toContain('Reading 300,000 rows…');
    await click('charts.progress.cancel');
    await until(() => byTestId('charts.cancelled.retry') !== null);
  });
});

describe('the settings', () => {
  it('labels every control, and offers the result’s columns', async () => {
    await chartOf('SELECT * FROM orders');
    for (const id of ['charts.config.x', 'charts.config.aggregate', 'charts.config.series.0']) {
      const el = byTestId(id);
      expect(el?.id, id).toBeTruthy();
      expect(document.querySelector(`label[for="${el?.id}"]`), id).not.toBeNull();
    }
    expect(options('charts.config.x')).toEqual(expect.arrayContaining(['', 'status', 'ordered_at', 'total']));
    expect(options('charts.config.x')).not.toContain('notes_json');
    // UI-27 (board NebCharts): the settings sit in a card beside the plot's.
    expect(byTestId('charts.config.x')?.closest('[data-slot="card"]')).not.toBeNull();
  });

  it('offers only numbers to sum, and every column to count', async () => {
    await chartOf('SELECT * FROM orders');
    await select('charts.config.aggregate', 'sum');
    expect(options('charts.config.series.0')).toEqual(['id', 'customer_id', 'total']);
    await select('charts.config.aggregate', 'count');
    expect(options('charts.config.series.0')).toContain('status');
  });

  it('disables pie with two series and says why, stops Add series at the type’s limit, and Suggest restores', async () => {
    const { chart } = await chartOf('SELECT * FROM orders', {
      type: 'line',
      x: 'ordered_at',
      series: [
        { column: 'total', aggregate: 'none' },
        { column: 'id', aggregate: 'none' },
      ],
    });
    const pie = byTestId('charts.config.type.pie');
    expect(pie?.hasAttribute('disabled') || pie?.getAttribute('data-disabled') !== null).toBe(true);
    expect(pie?.getAttribute('title')).toBe('This chart can’t show the series and x axis chosen');
    expect(byTestId('charts.config.addSeries.reason')).toBeNull();
    for (let i = 0; i < 5; i++) await click('charts.config.addSeries');
    await until(() => chart.spec.value?.series.length === 5);
    expect(inert('charts.config.addSeries')).toBe(true);
    expect(byTestId('charts.config.addSeries.reason')?.textContent?.trim()).toBe(
      'This chart type takes at most 5 series',
    );
    await click('charts.config.suggest');
    expect(chart.spec.value).toEqual({
      type: 'line',
      x: 'ordered_at',
      series: [{ column: 'total', aggregate: 'none' }],
    });
  });
});

describe('disabled reasons', () => {
  it('says why Remove series is disabled with one series, and drops the reason once there are two', async () => {
    const { chart } = await chartOf('SELECT * FROM orders', {
      type: 'line',
      x: 'ordered_at',
      series: [{ column: 'total', aggregate: 'none' }],
    });
    const reason = (): string | null => reasonOf('charts.config.series.0.remove');
    expect(reason()).toBe('A chart needs at least one series');
    expect(inert('charts.config.series.0.remove')).toBe(true);
    await click('charts.config.addSeries');
    await until(() => chart.spec.value?.series.length === 2);
    await until(() => reason() === null);
    expect(inert('charts.config.series.0.remove')).toBe(false);
  });

  it('keeps Export and Copy off in the ··· menu until a chart is drawn (UI-15)', async () => {
    mounted = await mountChart();
    await until(() => byTestId('charts.empty') !== null);
    await openMenu('charts.toolbar.more');
    for (const id of EXPORTS) expect(byTestId(id)?.hasAttribute('data-disabled'), id).toBe(true);
    const { host, core } = mounted;
    const result = await run(core, 'SELECT * FROM orders');
    host.results.value = [result];
    host.openedFrom.value = result.id;
    await until(
      () => byTestId('charts.config.saveImage') !== null && reasonOf('charts.config.saveImage') === null,
    );
    // The menu is still open: its items wake as the chart is drawn.
    await until(() => EXPORTS.every((id) => byTestId(id)?.hasAttribute('data-disabled') === false));
  });
});

describe('the plot', () => {
  it('draws one path per line series, the second dashed, with a legend for two', async () => {
    await chartOf('SELECT * FROM orders', {
      type: 'line',
      x: 'ordered_at',
      series: [
        { column: 'total', aggregate: 'none' },
        { column: 'customer_id', aggregate: 'none' },
      ],
    });
    const lines = (i: number) =>
      byTestId(`charts.plot.series.${i}`)?.querySelectorAll('path[fill="none"]') ?? [];
    expect(lines(0)).toHaveLength(1);
    expect(lines(1)[0]?.getAttribute('class')).toContain('stroke-chart-2');
    expect(lines(1)[0]?.getAttribute('stroke-dasharray')).toBe('6 3');
    expect(byTestId('charts.legend.item.1')?.textContent).toContain('customer_id');
  });

  it('shows a hostile category as text, with no element made from it', async () => {
    await chartOf(`SELECT '${HOSTILE}' AS label, 1 AS n`, {
      type: 'bar',
      x: 'label',
      series: [{ column: 'n', aggregate: 'sum' }],
    });
    // The axis clips it to 24 characters; the tooltip and the table show it whole.
    expect(plot().textContent).toContain(HOSTILE.slice(0, 23));
    expect(plot().querySelector('script')).toBeNull();
    expect(byTestId('charts.view')?.querySelector('script')).toBeNull();
  });

  it('names its type, series and points for assistive technology, as one tab stop', async () => {
    await chartOf('SELECT * FROM orders', {
      type: 'bar',
      x: 'status',
      series: [{ column: 'total', aggregate: 'sum' }],
    });
    expect(plot().getAttribute('role')).toBe('application');
    expect(plot().getAttribute('tabindex')).toBe('0');
    expect(plot().getAttribute('aria-label')).toMatch(/^Bar chart of sum of total by status, \d+ points?$/);
    // One tab stop: nothing inside the plot takes focus; the cursor moves within it.
    expect(plot().querySelectorAll('[tabindex]')).toHaveLength(0);
    // UI-27 (board NebCharts): a sum gets its total as the headline, captioned with what it sums.
    expect(byTestId('charts.headline')?.textContent).toContain('by status');
    expect(byTestId('charts.headline.total')?.textContent?.trim()).toMatch(/^[\d.,]+[KMB]?$/);
  });
});

describe('export', () => {
  it('offers Export and Copy once the chart is drawn, at the size the plot is drawn', async () => {
    const { chart } = await chartOf('SELECT * FROM orders');
    await openMenu('charts.toolbar.more');
    for (const id of EXPORTS) expect(byTestId(id)?.hasAttribute('data-disabled'), id).toBe(false);
    expect(chart.drawn.value).toEqual({
      size: { width: Number(plot().getAttribute('width')), height: Number(plot().getAttribute('height')) },
      locale: 'en',
    });
  });
});

describe('the keyboard', () => {
  it('moves a cursor along x with its tooltip and a live region, and Escape hides the tooltip', async () => {
    const { chart } = await chartOf('SELECT * FROM orders', {
      type: 'bar',
      x: 'status',
      series: [{ column: 'total', aggregate: 'sum' }],
    });
    const categories = chart.data.value?.categories ?? [];
    plot().focus();
    await press('ArrowRight');
    expect(byTestId('charts.plot.tooltip')?.textContent).toContain(categories[0] ?? '');
    expect(byTestId('charts.plot.announce')?.textContent).toMatch(
      new RegExp(`^${categories[0] ?? ''}: sum of total `),
    );
    await press('End');
    expect(byTestId('charts.plot.tooltip')?.textContent).toContain(categories.at(-1) ?? '');
    await press('Home');
    expect(byTestId('charts.plot.tooltip')?.textContent).toContain(categories[0] ?? '');
    await press('Escape');
    expect(byTestId('charts.plot.tooltip')).toBeNull();
  });

  // WP 5.22: what the live region said is in the language it was said in, so a switch clears it.
  it('a language switch clears what the live region last said', async () => {
    const { app } = await chartOf('SELECT * FROM orders', {
      type: 'bar',
      x: 'status',
      series: [{ column: 'total', aggregate: 'sum' }],
    });
    plot().focus();
    await press('ArrowRight');
    expect(byTestId('charts.plot.announce')?.textContent).not.toBe('');
    app.shell.i18n.global.locale.value = 'de';
    await settle();
    expect(byTestId('charts.plot.announce')?.textContent).toBe('');
  });

  it('changes series with ↑ and ↓ on a chart of several', async () => {
    await chartOf('SELECT * FROM orders', {
      type: 'bar',
      x: 'status',
      series: [
        { column: 'total', aggregate: 'sum' },
        { column: 'id', aggregate: 'sum' },
      ],
    });
    plot().focus();
    await press('ArrowRight');
    const focused = () =>
      byTestId('charts.plot.tooltip')?.querySelector('.font-medium:not(:first-child)')?.textContent ?? '';
    expect(focused()).toContain('sum of total');
    await press('ArrowDown');
    expect(focused()).toContain('sum of id');
  });
});

describe('the data table', () => {
  it('lists the chart’s points with Other last, virtualized past a few hundred rows', async () => {
    const { chart } = await chartOf('-- mock:rows=1200\nSELECT 1', {
      type: 'bar',
      x: 'name',
      series: [{ column: 'id', aggregate: 'count' }],
    });
    await click('charts.toolbar.mode.data');
    await until(() => byTestId('charts.table') !== null);
    expect(chart.state.value.show).toBe('data');
    const table = byTestId('charts.table');
    expect(table?.getAttribute('role')).toBe('table');
    expect(table?.getAttribute('aria-rowcount')).toBe(String(1_000 + 1 + 1));
    expect(byTestId('charts.table.row.0')?.textContent).toContain('row 1');
    expect(document.querySelectorAll('[data-testid^="charts.table.row."]').length).toBeLessThan(200);
    expect(chart.notices.value.map((n) => n.kind)).toContain('other');
  });
});
