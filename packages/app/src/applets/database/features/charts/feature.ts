import { ChartColumn, ClipboardCopy, FileDown, Save, Table2, X } from '@lucide/vue';
import type { ChartExportFormat } from '@suite/contracts';

import { defineFeature, type ContextKeys, type FeatureContext, type MenuContext } from '#app/shell/types';
import type { ChartSession } from './composables/session';
import { copyChartData, copyChartImage, saveChart } from './export/save';
import { useChartsStore } from './stores/charts';

// Charts from results (WP 5.15): a Chart sub-tab in the query tab's results area, contributed as a result view, so the
// query feature hosts it without either importing the other. "Chart" on a result's toolbar (or the palette) opens it
// through query.showResultView; the commands act on the active query tab's chart.

/** The result view's id: the sub-tab is `view:chart`, and the tab keeps the chart's state under it. */
export const CHART_VIEW = 'chart';

let feature: FeatureContext | null = null;

const onQueryTab = (c: ContextKeys): boolean => c['tab.type'] === 'query';
const activeChart = () => useChartsStore().get(feature?.tabs.active()?.id);

/** A command on the active tab's chart, with the feature's context; nothing when the tab has none. */
const onChart =
  (action: (chart: ChartSession, ctx: FeatureContext) => Promise<boolean>) => (): Promise<boolean> | undefined => {
    const chart = activeChart();
    return chart && feature ? action(chart, feature) : undefined;
  };
const exportAs = (format: ChartExportFormat) => onChart((chart, ctx) => saveChart(ctx, chart, format));

export interface ShowChartArgs {
  tabId?: string;
  resultId?: string;
}

export default defineFeature({
  id: 'charts',
  resultViews: [{ id: CHART_VIEW, title: 'charts.tab', component: () => import('./components/ChartView.vue') }],
  commands: [
    {
      id: 'charts.show',
      title: 'charts.command.show',
      category: 'charts.category',
      icon: ChartColumn,
      when: onQueryTab,
      run: (args: ShowChartArgs | undefined) =>
        feature?.commands.execute('query.showResultView', {
          view: CHART_VIEW,
          ...(typeof args?.tabId === 'string' ? { tabId: args.tabId } : {}),
          ...(typeof args?.resultId === 'string' ? { resultId: args.resultId } : {}),
        }),
    },
    {
      id: 'charts.toggleData',
      title: 'charts.command.toggleData',
      category: 'charts.category',
      icon: Table2,
      when: onQueryTab,
      run: () => {
        const chart = activeChart();
        chart?.setShow(chart.state.value.show === 'chart' ? 'data' : 'chart');
      },
    },
    {
      id: 'charts.save',
      title: 'charts.command.save',
      category: 'charts.category',
      icon: Save,
      when: onQueryTab,
      run: () => activeChart()?.saveToQuery(),
    },
    {
      id: 'charts.close',
      title: 'charts.command.close',
      category: 'charts.category',
      icon: X,
      when: onQueryTab,
      run: () => activeChart()?.close(),
    },
    {
      id: 'charts.exportSvg',
      title: 'charts.command.exportSvg',
      category: 'charts.category',
      icon: FileDown,
      when: onQueryTab,
      run: exportAs('svg'),
    },
    {
      id: 'charts.exportPng',
      title: 'charts.command.exportPng',
      category: 'charts.category',
      icon: FileDown,
      when: onQueryTab,
      run: exportAs('png'),
    },
    {
      id: 'charts.copyImage',
      title: 'charts.command.copyImage',
      category: 'charts.category',
      icon: ClipboardCopy,
      when: onQueryTab,
      run: onChart((chart, ctx) => copyChartImage(ctx, chart)),
    },
    {
      id: 'charts.copyData',
      title: 'charts.command.copyData',
      category: 'charts.category',
      icon: ClipboardCopy,
      when: onQueryTab,
      run: onChart((chart, ctx) => copyChartData(ctx, chart)),
    },
  ],
  menus: [
    {
      menu: 'resultToolbar',
      command: 'charts.show',
      title: 'charts.toolbarButton',
      // The toolbar adds the result's id.
      args: (ctx: MenuContext) => ({ tabId: ctx.target?.tabId }),
      group: '2-view',
      order: 1,
    },
  ],
  setup(ctx) {
    feature = ctx;
    return () => {
      feature = null;
    };
  },
});
