import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { defineComponent, h, shallowRef } from 'vue';
import { createI18n } from 'vue-i18n';

import type { ResultViewDefinition } from '#app/shell/types';
import ResultsArea from '../components/ResultsArea.vue';
import { resultViewTab } from '../composables/result-views';
import type { QueryTab } from '../composables/tab-controller';
import catalog from '../locales/en.json';

// D4 final review, items 4–6: the results area's running indicator, its finished summary and its sub-tabs, on a
// stand-in tab (the run itself is covered by results.test.ts).

type Wrapper = ReturnType<typeof mount>;
let wrapper: Wrapper | null = null;
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
});

interface RunLike {
  results: unknown[];
  messages: unknown[];
  finished: boolean;
  startedAt: number;
  status?: string;
  durationMs?: number;
}

const selected: string[] = [];

function render(
  run: RunLike,
  messages: typeof catalog = catalog,
  options: {
    plan?: boolean;
    active?: string;
    views?: readonly ResultViewDefinition[];
    open?: string[];
    /** A pinned result, r1; on unless false. */
    pinned?: boolean;
  } = {},
): Wrapper {
  selected.length = 0;
  const tab = {
    run: shallowRef(run),
    pinned: shallowRef(
      options.pinned === false
        ? []
        : [{ info: { resultId: 'r1' }, pinned: true, title: 'SELECT … customers' }],
    ),
    plan: shallowRef(
      options.plan ? { status: 'running', sql: 'SELECT 1', sqlOffset: 0, analyze: false } : null,
    ),
    flow: {
      active: shallowRef(options.active ?? 'messages'),
      select: (id: string) => void selected.push(id),
      setPinned: () => undefined,
    },
    running: shallowRef(!run.finished),
    failure: shallowRef(null),
    jumpToMessage: () => undefined,
    resultViews: {
      open: shallowRef(options.open ?? []),
      hostFor: (id: string) => ({ tabId: `host of ${id}` }),
    },
  } as unknown as QueryTab;
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: messages } });
  wrapper = mount(ResultsArea, {
    props: { tab, views: options.views ?? [] },
    // A result's grid needs the whole app; these tests are about the sub-tabs.
    global: { plugins: [i18n], stubs: { ResultTab: true } },
    attachTo: document.body,
  });
  return wrapper;
}

const text = (el: { text(): string }): string => el.text().replace(/\s+/g, ' ').trim();

describe('results area', () => {
  it('shows a turning spinner (a status) with its text while the run goes', () => {
    const w = render({ results: [], messages: [], finished: false, startedAt: Date.now() });
    const spinner = w.find('svg[role="status"]');
    expect(spinner.exists()).toBe(true);
    // CommonSpinner turns, except under reduced motion (design language §7 item 5).
    expect(spinner.classes()).toContain('animate-spin');
    // The progress text is the live region; the spinner's own "Loading" stays out of the accessibility tree.
    expect(spinner.attributes('aria-hidden')).toBe('true');
    expect(text(w.get('[data-testid="query.results.progress"]'))).toBe(catalog.query.results.running);
  });

  it('shows the running statement’s read progress, with the total when the server knows it', () => {
    const message = (progress: unknown) => ({
      index: 0,
      sql: 'SELECT 1',
      status: 'running',
      progress,
      notices: [],
    });
    const progress = {
      readRows: 12_345_678,
      readBytes: 96 * 1024 * 1024,
      totalRows: 100_000_000,
      elapsedMs: 900,
    };
    let w = render({ results: [], messages: [message(progress)], finished: false, startedAt: Date.now() });
    expect(text(w.get('[data-testid="query.run.progress"]'))).toBe('Read 12.3 M of ~100 M rows · 96 MiB');
    w.unmount();
    w = render({
      results: [],
      messages: [message({ ...progress, totalRows: null })],
      finished: false,
      startedAt: Date.now(),
    });
    expect(text(w.get('[data-testid="query.run.progress"]'))).toBe('Read 12.3 M rows · 96 MiB');
    w.unmount();
    w = render({ results: [], messages: [message(undefined)], finished: false, startedAt: Date.now() });
    expect(w.find('[data-testid="query.run.progress"]').exists()).toBe(false);
  });

  it('says how the run ended in words, with its tone (UI-4b, UI-21: "3 rows in 34 ms")', () => {
    const finished = { messages: [], finished: true, startedAt: 0, durationMs: 34 };
    const result = {
      info: { resultId: 'r2' },
      pinned: false,
      title: 'SELECT … orders',
      source: { rowCount: { value: 3 } },
    };
    const summary = (run: RunLike): string => text(render(run).get('[data-testid="query.results.summary"]'));
    // The tone is the icon's colour, beside the words (UI-21, board NebQuery; calm-UI pass: an icon, not a tile).
    const tone = (): string | undefined =>
      wrapper?.get('[data-testid="query.results.icon"]').attributes('data-tone');

    expect(summary({ ...finished, results: [result], status: 'ok' })).toBe('3 rows in 34 ms');
    expect(tone()).toBe('success');
    wrapper?.unmount();
    expect(summary({ ...finished, results: [], status: 'ok' })).toBe('Finished in 34 ms');
    wrapper?.unmount();
    expect(summary({ ...finished, results: [result, result], status: 'ok' })).toBe('Finished in 34 ms');
    wrapper?.unmount();
    expect(summary({ ...finished, results: [], status: 'error' })).toBe('Finished with errors in 34 ms');
    expect(tone()).toBe('danger');
    wrapper?.unmount();
    expect(summary({ ...finished, results: [], status: 'cancelled' })).toBe('Cancelled after 34 ms');
    expect(tone()).toBe('warning');
    wrapper?.unmount();

    // The word order is the translation's.
    const reordered = {
      ...catalog,
      query: {
        ...catalog.query,
        results: {
          ...catalog.query.results,
          summary: { ...catalog.query.results.summary, ok: '{duration}: finished' },
        },
      },
    };
    const run = { ...finished, results: [], status: 'ok' };
    expect(text(render(run, reordered).get('[data-testid="query.results.summary"]'))).toBe('34 ms: finished');
  });

  it('draws the sub-tabs as a segmented control, the shown one raised (UI-21, board NebQuery)', () => {
    const w = render({
      results: [],
      messages: [],
      finished: true,
      startedAt: 0,
      status: 'ok',
      durationMs: 1,
    });
    const shown = w.get('[data-testid="query.results.tab.messages"]');
    expect(shown.attributes('aria-selected')).toBe('true');
    expect(shown.classes()).toContain('bg-background');
    expect(w.get('[role="tablist"]').classes()).toContain('bg-neutral-soft');
  });

  it('shows no tab strip while Messages is the only sub-tab, as before a run or after one with no rows', () => {
    const before = render({ results: [], messages: [], finished: false, startedAt: 0 }, catalog, {
      pinned: false,
    });
    expect(before.find('[role="tablist"]').exists()).toBe(false);
    expect(before.find('[role="tabpanel"]').exists()).toBe(false);
    wrapper?.unmount();
    const written = { results: [], messages: [], finished: true, startedAt: 0, status: 'ok', durationMs: 1 };
    expect(render(written, catalog, { pinned: false }).find('[role="tablist"]').exists()).toBe(false);
    wrapper?.unmount();
    // A plan is a second sub-tab: the strip is back.
    const tabs = render(written, catalog, { pinned: false, plan: true })
      .findAll('[role="tab"]')
      .map((el) => el.attributes('data-tab-id'));
    expect(tabs).toEqual(['plan', 'messages']);
  });

  it('puts the Plan sub-tab after the results and before Messages, once there is a plan', () => {
    const finished = { results: [], messages: [], finished: true, startedAt: 0, status: 'ok', durationMs: 1 };
    expect(render(finished).find('[data-testid="query.results.tab.plan"]').exists()).toBe(false);
    wrapper?.unmount();
    const tabs = render(finished, catalog, { plan: true })
      .findAll('[role="tab"]')
      .map((el) => el.attributes('data-tab-id'));
    expect(tabs).toEqual(['r1', 'plan', 'messages']);
  });

  it('reaches the Plan sub-tab with ← and →', async () => {
    const finished = { results: [], messages: [], finished: true, startedAt: 0, status: 'ok', durationMs: 1 };
    const w = render(finished, catalog, { plan: true, active: 'r1' });
    await w.get('[role="tablist"]').trigger('keydown', { key: 'ArrowRight' });
    expect(selected).toEqual(['plan']);
    expect(document.activeElement?.getAttribute('data-tab-id')).toBe('plan');
    wrapper?.unmount();

    const back = render(finished, catalog, { plan: true, active: 'messages' });
    await back.get('[role="tablist"]').trigger('keydown', { key: 'ArrowLeft' });
    expect(selected).toEqual(['plan']);
  });

  it('keeps the Plan sub-tab when a new run starts', async () => {
    const w = render(
      { results: [], messages: [], finished: true, startedAt: 0, status: 'ok', durationMs: 1 },
      catalog,
      { plan: true },
    );
    const tab = (w.props() as Record<string, unknown>).tab as { run: { value: RunLike } };
    tab.run.value = { results: [], messages: [], finished: false, startedAt: Date.now() };
    await w.vm.$nextTick();
    expect(w.find('[data-testid="query.results.tab.plan"]').exists()).toBe(true);
  });

  const FakeView = defineComponent({
    props: { host: { type: Object, required: true } },
    setup: (props) => () => h('p', { 'data-testid': 'fake.view' }, (props.host as { tabId: string }).tabId),
  });
  const views: ResultViewDefinition[] = [
    { id: 'chart', title: 'query.results.messages', component: () => Promise.resolve(FakeView) },
    { id: 'unopened', title: 'query.results.messages', component: () => Promise.resolve(FakeView) },
  ];
  const finished = { results: [], messages: [], finished: true, startedAt: 0, status: 'ok', durationMs: 1 };

  it('puts an open result view after the results and before Plan and Messages (WP 5.15)', () => {
    const tabs = render(finished, catalog, { plan: true, views, open: ['chart', 'gone'] })
      .findAll('[role="tab"]')
      .map((el) => el.attributes('data-tab-id'));
    expect(tabs).toEqual(['r1', resultViewTab('chart'), 'plan', 'messages']);
  });

  it('reaches a result view with ← and →', async () => {
    const w = render(finished, catalog, { views, open: ['chart'], active: 'r1' });
    await w.get('[role="tablist"]').trigger('keydown', { key: 'ArrowRight' });
    expect(selected).toEqual([resultViewTab('chart')]);
    expect(document.activeElement?.getAttribute('data-tab-id')).toBe(resultViewTab('chart'));
  });

  it("renders the active view's component with its host", async () => {
    const w = render(finished, catalog, { views, open: ['chart'], active: resultViewTab('chart') });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await w.vm.$nextTick();
    expect(w.get('[data-testid="fake.view"]').text()).toBe('host of chart');
    expect(w.get('[data-testid="query.results.tab.chart"]').attributes('aria-selected')).toBe('true');
  });
});
