import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { shallowRef } from 'vue';
import { createI18n } from 'vue-i18n';

import ResultsArea from '../components/ResultsArea.vue';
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

function render(run: RunLike, messages: typeof catalog = catalog): Wrapper {
  const tab = {
    run: shallowRef(run),
    pinned: shallowRef([{ info: { resultId: 'r1' }, pinned: true, title: 'SELECT … customers' }]),
    flow: { active: shallowRef('messages'), select: () => undefined, setPinned: () => undefined },
    running: shallowRef(!run.finished),
    failure: shallowRef(null),
    jumpToMessage: () => undefined,
  } as unknown as QueryTab;
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: messages } });
  wrapper = mount(ResultsArea, { props: { tab }, global: { plugins: [i18n] } });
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

  it('builds the finished summary from query.results.summary, the separator hidden from screen readers', () => {
    const run = { results: [], messages: [], finished: true, startedAt: 0, status: 'ok', durationMs: 12 };
    const summary = render(run).get('[data-testid="query.results.summary"]');
    expect(text(summary)).toBe('Finished · 12 ms');
    const separator = summary.findAll('[aria-hidden="true"]').filter((el) => el.text().trim() === '·');
    expect(separator).toHaveLength(1);
    wrapper?.unmount();

    // The word order is the translation's.
    const reordered = {
      ...catalog,
      query: {
        ...catalog.query,
        results: { ...catalog.query.results, summary: '{duration} {separator} {status}' },
      },
    };
    expect(text(render(run, reordered).get('[data-testid="query.results.summary"]'))).toBe(
      '12 ms · Finished',
    );
  });

  it('gives the underline tabs no hover fill, in light or dark themes', () => {
    const w = render({
      results: [],
      messages: [],
      finished: true,
      startedAt: 0,
      status: 'ok',
      durationMs: 1,
    });
    for (const id of ['query.results.tab.r1', 'query.results.tab.messages']) {
      const classes = w.get(`[data-testid="${id}"]`).classes();
      expect(classes, id).toContain('hover:bg-transparent');
      expect(classes, id).toContain('dark:hover:bg-transparent');
      expect(classes, id).not.toContain('dark:hover:bg-surface-3');
    }
  });
});
