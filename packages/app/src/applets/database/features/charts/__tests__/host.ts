import { BarChart3 } from '@lucide/vue';
import type { ResultInfo } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { vi } from 'vitest';
import { defineComponent, h, shallowRef, type PropType, type ShallowRef } from 'vue';

import {
  CONNECTION_IDS,
  mountTestApp,
  openConnection,
  settle,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { defineFeature, type FeatureDefinition, type ResultViewHost, type ResultViewSource } from '#app/shell/types';
import ChartView from '../components/ChartView.vue';
import feature from '../feature';
import catalog from '../locales/en.json';
import { useChartsStore } from '../stores/charts';

// The chart's tests run it against a stand-in for the query tab that hosts it (features never import each other, so
// the query feature isn't here): a ResultViewHost whose results come from real runs on the mock core, shown in a tab of
// a test-only feature. The browser and e2e specs cover the chart in a real query tab.

export { CONNECTION_IDS, settle, type TestApp };

export interface FakeHost extends ResultViewHost {
  readonly results: ShallowRef<readonly ResultViewSource[]>;
  readonly openedFrom: ShallowRef<string | null>;
  readonly savedQueryId: ShallowRef<string | null>;
  /** Every state written, in order. */
  readonly written: unknown[];
  closed: number;
  /** Runs the onDispose callbacks, as the query tab does when it closes. */
  dispose(): void;
}

export function fakeHost(tabId: string, state: unknown = null): FakeHost {
  let current = state;
  const disposers: (() => void)[] = [];
  const host: FakeHost = {
    tabId,
    connectionId: CONNECTION_IDS.localSqlite,
    results: shallowRef<readonly ResultViewSource[]>([]),
    openedFrom: shallowRef<string | null>(null),
    savedQueryId: shallowRef<string | null>(null),
    written: [],
    closed: 0,
    state: () => current,
    setState(value) {
      current = JSON.parse(JSON.stringify(value)) as unknown;
      host.written.push(current);
      return true;
    },
    close() {
      host.closed += 1;
    },
    onDispose: (callback) => void disposers.push(callback),
    dispose: () => disposers.splice(0).forEach((callback) => callback()),
  };
  return host;
}

/** A result's source as the query tab would describe it. */
export const sourceOf = (info: ResultInfo, statementIndex = 0, pinned = false): ResultViewSource => ({
  id: info.resultId,
  resultId: info.resultId,
  title: 'SELECT …',
  pinned,
  statementIndex,
  columns: info.columns,
  complete: info.complete,
  rowCount: info.rowCount,
  truncated: info.truncated,
});

/** Runs `sql` on the local SQLite fixture and answers its first result, once the run has finished. */
export async function run(core: CoreClient, sql: string, statementIndex = 0): Promise<ResultViewSource> {
  let info: ResultInfo | null = null;
  let finished = false;
  const offOpened = core.on('query.resultOpened', (event) => void (info ??= event.result));
  const offFinished = core.on('query.runFinished', () => void (finished = true));
  try {
    await core.query.run({ connectionId: CONNECTION_IDS.localSqlite, sessionKey: 'tab:charts', sql, sqlOffset: 0 });
    for (let i = 0; i < 1_000 && !finished; i++) await settle(10);
  } finally {
    offOpened();
    offFinished();
  }
  const opened = info as ResultInfo | null;
  if (!opened) throw new Error(`No result from ${sql}`);
  return sourceOf(await core.results.info({ resultId: opened.resultId }), statementIndex);
}

const HOST_TAB = 'chartHost';
const hosts = new Map<string, FakeHost>();

/** A test tab that shows the chart for its host. */
const HostTab = defineComponent({
  props: { tab: { type: Object as PropType<{ id: string }>, required: true } },
  setup: (props) => () => {
    const host = hosts.get(props.tab.id);
    return host ? h(ChartView, { host }) : null;
  },
});

const hostFeature = defineFeature({
  id: 'chart-host',
  tabTypes: [{ type: HOST_TAB, component: () => Promise.resolve(HostTab), icon: BarChart3, title: () => 'host' }],
});

export interface MountedChart {
  app: TestApp;
  host: FakeHost;
  core: CoreClient;
}

/**
 * The app with the charts feature (and `features`, e.g. stand-in commands), local SQLite open, and `state` in a host
 * tab (shown unless `show` is false).
 */
export async function mountChart(
  options: { state?: unknown; show?: boolean; features?: FeatureDefinition[] } = {},
): Promise<MountedChart> {
  // happy-dom lays nothing out: the plot reads its size from these.
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(400);
  const app = await mountTestApp({
    features: [
      { feature, applet: 'database' },
      { feature: hostFeature, applet: 'database' },
      ...(options.features ?? []).map((extra) => ({ feature: extra, applet: null })),
    ],
    catalogs: [catalog],
  });
  await openConnection(app, CONNECTION_IDS.localSqlite);
  const core = app.shell.featureContext.core;
  const tabId = `charts-test-${hosts.size + 1}`;
  const host = fakeHost(tabId, options.state ?? null);
  hosts.set(tabId, host);
  if (options.show ?? true)
    app.shell.tabs.open(
      { id: tabId, type: HOST_TAB, title: 'host', connectionId: CONNECTION_IDS.localSqlite, pinned: false, payload: {} },
      { activate: true },
    );
  return { app, host, core };
}

/** The chart session of `host`, made by the view, or by the store when no view is shown. */
export const sessionOf = (app: TestApp, host: FakeHost) =>
  useChartsStore().ensure(host, app.shell.featureContext);

/** Waits until `check` holds (polling every 10 ms). */
export async function until(check: () => boolean, timeoutMs = 10_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for a condition');
    await settle(10);
  }
}
