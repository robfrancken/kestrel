import type { ColumnMeta, ResultInfo } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { computed, defineComponent, h, shallowRef, type PropType } from 'vue';

import { mountTestApp, type TestApp } from '#app/shell/__tests__/harness';
import { defineFeature, type ResultViewHost } from '#app/shell/types';
import {
  RESULT_VIEW_STATE_MAX_BYTES,
  createResultViews,
  resultViewTab,
  type ResultViewsDeps,
} from '../composables/result-views';
import type { ResultEntry, RunState } from '../composables/run-events';
import type { ResultView } from '../composables/result-view';
import { DEFAULT_PAYLOAD, type QueryTabPayload } from '../composables/tab-controller';
import feature from '../feature';
import catalog from '../locales/en.json';
import { CONNECTION_IDS, newTab, openAccepting, until, waitFor } from './helpers';

// WP 5.15 plan §2.4 (PR 2): a query tab hosts the result views other features contribute (`resultViews`) as sub-tabs
// of its results area, keeping each view's state in the tab's payload.

const columns: ColumnMeta[] = [{ name: 'n', typeName: 'int', kind: 'number', nullable: false, source: null }];

function entry(resultId: string, statementIndex: number, pinned = false): ResultEntry {
  return {
    info: {
      resultId,
      runId: 'run',
      statementIndex,
      columns,
      rowCount: 0,
      complete: false,
      truncated: false,
      editable: null,
      notEditableReason: null,
    },
    title: `SELECT … ${resultId}`,
    source: { complete: shallowRef(true), rowCount: shallowRef(3) },
    pinned,
  } as unknown as ResultEntry;
}

function fixture(payload: Partial<QueryTabPayload> = {}) {
  const state = shallowRef<QueryTabPayload>({ ...DEFAULT_PAYLOAD, ...payload });
  const writes: QueryTabPayload[] = [];
  const active = shallowRef('messages');
  const pinned = shallowRef<ResultEntry[]>([]);
  const run = shallowRef<RunState | null>(null);
  const views = new Map<ResultEntry, ResultView>();
  const viewOf = (e: ResultEntry): ResultView => {
    let view = views.get(e);
    if (!view) {
      const info = shallowRef<ResultInfo>(e.info);
      view = { entry: e, info, source: shallowRef(e.source), complete: computed(() => true) } as unknown as ResultView;
      views.set(e, view);
    }
    return view;
  };
  const deps: ResultViewsDeps = {
    tabId: 't1',
    connectionId: 'c1',
    flow: { pinned, active, select: (id: string) => void (active.value = id), viewOf },
    run,
    payload: () => state.value,
    patchPayload: (patch) => {
      state.value = { ...state.value, ...patch };
      writes.push(state.value);
    },
  };
  const setRun = (...results: ResultEntry[]): void => {
    run.value = { results } as unknown as RunState;
  };
  return { views: createResultViews(deps), state, writes, active, pinned, setRun, viewOf };
}

describe('result views in a query tab', () => {
  it('opens a view as a sub-tab, remembering the result it was opened from', () => {
    const f = fixture();
    f.setRun(entry('r1', 0), entry('r2', 1));
    f.views.show('chart', 'r2');
    expect(f.state.value.resultViews).toEqual({ chart: null });
    expect(f.active.value).toBe(resultViewTab('chart'));
    expect(f.views.open.value).toEqual(['chart']);
    expect(f.views.hostFor('chart').openedFrom.value).toBe('r2');
  });

  it('ignores a result the tab does not hold, and an id that is not a view id', () => {
    const f = fixture();
    f.setRun(entry('r1', 0));
    f.views.show('chart', 'elsewhere');
    expect(f.views.hostFor('chart').openedFrom.value).toBeNull();
    f.views.show('Not a view!');
    expect(f.views.open.value).toEqual(['chart']);
  });

  it('lists pinned results first, each as the grid shows it, and follows a sort', () => {
    const f = fixture({ savedQueryId: 'sq1' });
    const kept = entry('p1', 0, true);
    f.pinned.value = [kept];
    const fresh = entry('r1', 0);
    f.setRun(fresh);
    const host = f.views.hostFor('chart');
    expect(host.tabId).toBe('t1');
    expect(host.connectionId).toBe('c1');
    expect(host.savedQueryId.value).toBe('sq1');
    expect(host.results.value.map((r) => [r.id, r.pinned, r.statementIndex])).toEqual([
      ['p1', true, 0],
      ['r1', false, 0],
    ]);
    expect(host.results.value[1]).toMatchObject({ resultId: 'r1', complete: true, rowCount: 3, columns });
    f.viewOf(fresh).info.value = { ...fresh.info, resultId: 'sorted', complete: true };
    expect(host.results.value[1]).toMatchObject({ id: 'r1', resultId: 'sorted' });
  });

  it('forgets the result it was opened from once a new run replaces it', () => {
    const f = fixture();
    f.setRun(entry('r1', 0));
    f.views.show('chart', 'r1');
    const host = f.views.hostFor('chart');
    f.setRun(entry('r9', 0));
    expect(host.openedFrom.value).toBeNull();
  });

  it('keeps the view state as JSON in the payload, refusing state past RESULT_VIEW_STATE_MAX_BYTES', () => {
    const f = fixture();
    f.views.show('chart');
    const host = f.views.hostFor('chart');
    const state = { version: 1, spec: { type: 'bar' } };
    expect(host.setState(state)).toBe(true);
    state.version = 2;
    expect(host.state()).toEqual({ version: 1, spec: { type: 'bar' } });
    expect(f.state.value.resultViews).toEqual({ chart: { version: 1, spec: { type: 'bar' } } });
    expect(host.setState({ big: 'é'.repeat(RESULT_VIEW_STATE_MAX_BYTES / 2) })).toBe(false);
    expect(host.state()).toEqual({ version: 1, spec: { type: 'bar' } });
  });

  it('closes a view: its state goes, its callbacks run once, and the first result shows', () => {
    const f = fixture();
    f.setRun(entry('r1', 0));
    f.views.show('chart', 'r1');
    const host = f.views.hostFor('chart');
    host.setState({ a: 1 });
    let disposed = 0;
    host.onDispose(() => void (disposed += 1));
    host.close();
    expect(f.state.value.resultViews).toEqual({});
    expect(f.views.open.value).toEqual([]);
    expect(f.active.value).toBe('r1');
    f.views.dispose();
    expect(disposed).toBe(1);
  });

  it('runs every open view’s callbacks once when the tab goes', () => {
    const f = fixture();
    f.views.show('chart');
    let disposed = 0;
    f.views.hostFor('chart').onDispose(() => void (disposed += 1));
    f.views.dispose();
    f.views.dispose();
    expect(disposed).toBe(1);
  });

  it('reads a restored payload defensively: own view ids only, nothing merged, no oversized state', () => {
    const restored = JSON.parse(
      `{"__proto__":{"polluted":true},"constructor":{"a":1},"Bad id":1,"chart":{"a":1},"big":"${'x'.repeat(
        RESULT_VIEW_STATE_MAX_BYTES + 1,
      )}"}`,
    ) as Record<string, unknown>;
    const f = fixture({ resultViews: restored });
    expect(f.views.open.value).toEqual(['chart']);
    expect(f.views.hostFor('chart').state()).toEqual({ a: 1 });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    f.views.hostFor('chart').setState({ a: 2 });
    const written = f.state.value.resultViews ?? {};
    expect(Object.keys(written)).toEqual(['chart']);
    expect(Object.getPrototypeOf(written)).toBe(Object.prototype);
    for (const odd of [[1, 2], 'x', null, 7])
      expect(fixture({ resultViews: odd as never }).views.open.value, JSON.stringify(odd)).toEqual([]);
  });

  it('drops the views no feature registers any more, writing only when something goes', () => {
    const f = fixture({ resultViews: { chart: null, gone: { a: 1 } } });
    f.views.retain(new Set(['chart', 'other']));
    expect(f.views.open.value).toEqual(['chart']);
    expect(f.state.value.resultViews).toEqual({ chart: null });
    const writes = f.writes.length;
    f.views.retain(new Set(['chart']));
    expect(f.writes).toHaveLength(writes);
  });
});

describe('result views in the app', () => {
  let app: TestApp | null = null;
  afterEach(() => {
    app?.unmount();
    app = null;
  });

  const FakeView = defineComponent({
    props: { host: { type: Object as PropType<ResultViewHost>, required: true } },
    setup: (props) => () =>
      h(
        'div',
        { 'data-testid': 'fake.view' },
        `${props.host.results.value.length} results, from ${props.host.openedFrom.value ?? 'none'}`,
      ),
  });
  const fake = defineFeature({
    id: 'fake-view',
    resultViews: [{ id: 'fake', title: 'fake.title', component: () => Promise.resolve(FakeView) }],
  });

  it('query.showResultView opens a contributed view on the active query tab, next to its results', async () => {
    app = await mountTestApp({
      features: [
        { feature, applet: 'database' },
        { feature: fake, applet: 'database' },
      ],
      catalogs: [catalog, { fake: { title: 'Fake' } }],
    });
    await openAccepting(app, CONNECTION_IDS.localSqlite);
    const tab = await newTab(app, { sql: 'SELECT * FROM customers LIMIT 3' });
    await app.shell.commands.execute('query.runAll', { tabId: tab.id });
    await until(() => tab.run.value?.finished === true);
    const resultId = tab.run.value?.results[0]?.info.resultId ?? '';
    await app.shell.commands.execute('query.showResultView', { view: 'fake', resultId });
    const subTab = await waitFor('query.results.tab.fake');
    expect(subTab.textContent?.trim()).toBe('Fake');
    expect(subTab.getAttribute('aria-selected')).toBe('true');
    expect((await waitFor('fake.view')).textContent).toBe(`1 results, from ${resultId}`);
    expect(app.shell.tabs.active()?.payload).toMatchObject({ resultViews: { fake: null } });
    const area = document.querySelector('[data-testid="query.resultsArea"]');
    const ids = [...(area?.querySelectorAll('[role="tab"]') ?? [])].map((el) => el.getAttribute('data-tab-id'));
    expect(ids).toEqual([resultId, resultViewTab('fake'), 'messages']);
  });
});
