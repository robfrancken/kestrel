import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildRegistry } from '#app/shell/registry';
import { defineFeature } from '#app/shell/types';
import feature, { CHART_VIEW } from '../feature';
import { useChartsStore } from '../stores/charts';
import { mountChart, run, until, type MountedChart } from './host';

// The feature's registrations (WP 5.15 plan §2.6): the Chart result view, "Chart" on every result's toolbar, which opens
// it through the query tab's query.showResultView, and the commands on the active tab's chart.

vi.setConfig({ testTimeout: 60_000 });

let mounted: MountedChart | null = null;
afterEach(() => {
  mounted?.app.unmount();
  mounted = null;
  vi.restoreAllMocks();
});

describe('the charts feature', () => {
  it('contributes the Chart result view and a Chart button on every result toolbar', () => {
    const registry = buildRegistry([feature]);
    expect(registry.resultViews.map((v) => v.id)).toEqual([CHART_VIEW]);
    const button = registry.menus.find((m) => m.menu === 'resultToolbar');
    expect(button).toMatchObject({ command: 'charts.show', title: 'charts.toolbarButton' });
    expect(button?.args?.({ target: { tabId: 't1', resultId: 'r1' } } as never)).toEqual({ tabId: 't1' });
  });

  it('opens the chart through the query tab, passing on only the tab and the result', async () => {
    const calls: unknown[] = [];
    // A stand-in for the query feature's command, which hosts the view.
    const query = defineFeature({
      id: 'query-stub',
      commands: [{ id: 'query.showResultView', title: 'x', run: (args) => void calls.push(args) }],
    });
    mounted = await mountChart({ show: false, features: [query] });
    const { commands } = mounted.app.shell.featureContext;
    await commands.execute('charts.show', { tabId: 't1', resultId: 'r1', extra: 'ignored' });
    await commands.execute('charts.show');
    expect(calls).toEqual([{ view: CHART_VIEW, tabId: 't1', resultId: 'r1' }, { view: CHART_VIEW }]);
  });

  it('acts on the active tab’s chart: Data and back, and Close', async () => {
    mounted = await mountChart();
    const { app, host, core } = mounted;
    host.results.value = [await run(core, 'SELECT * FROM orders')];
    await until(() => useChartsStore().get(host.tabId)?.status.value === 'ready');
    const chart = useChartsStore().get(host.tabId);
    await app.shell.featureContext.commands.execute('charts.toggleData');
    expect(chart?.state.value.show).toBe('data');
    await app.shell.featureContext.commands.execute('charts.toggleData');
    expect(chart?.state.value.show).toBe('chart');
    await app.shell.featureContext.commands.execute('charts.close');
    expect(host.closed).toBe(1);
  });

  it('exports and copies the active tab’s chart, and does nothing without one', async () => {
    const registry = buildRegistry([feature]);
    expect([...registry.commands.keys()]).toEqual(
      expect.arrayContaining(['charts.exportSvg', 'charts.exportPng', 'charts.copyImage', 'charts.copyData']),
    );
    mounted = await mountChart();
    const { app, host, core } = mounted;
    const { commands, platform } = app.shell.featureContext;
    const writeText = vi.spyOn(platform.clipboard, 'writeText').mockResolvedValue();
    const saveFile = vi.spyOn(platform, 'saveFile').mockResolvedValue(null);
    expect(await commands.execute('charts.copyData')).toBeUndefined();
    host.results.value = [await run(core, 'SELECT * FROM orders')];
    await until(() => useChartsStore().get(host.tabId)?.status.value === 'ready');
    expect(await commands.execute('charts.copyData')).toBe(true);
    expect(writeText.mock.calls[0]?.[0]).toMatch(/^ordered_at\ttotal\n\d{4}-\d\d-\d\d/);
    // The browser prompt is cancelled: nothing is written.
    vi.spyOn(app.shell.featureContext.dialogs, 'prompt').mockResolvedValue(null);
    expect(await commands.execute('charts.exportSvg')).toBe(false);
    expect(saveFile).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: 'chart.svg', grant: true }));
  });

  it('drops the chart’s session when the query tab disposes of its sub-tab', async () => {
    mounted = await mountChart();
    const { host } = mounted;
    await until(() => useChartsStore().get(host.tabId) !== null);
    host.dispose();
    expect(useChartsStore().get(host.tabId)).toBeNull();
  });
});
