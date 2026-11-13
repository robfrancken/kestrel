import type { ExplainPlan } from '@suite/contracts';
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { createI18n } from 'vue-i18n';

import catalog from '#app/applets/database/features/query/locales/en.json';
import PlanTree from '../components/PlanTree.vue';
import { analyzedPlan, bigPlan } from './fixtures';

// WP 5.9 plan Task F1b: the plan's tree, a virtualised WAI-ARIA treegrid driven from the keyboard.

type Wrapper = ReturnType<typeof mount<typeof PlanTree>>;
let wrapper: Wrapper | null = null;
// happy-dom lays nothing out: the virtualiser reads the scroller's size from offsetHeight.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1000);
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

function render(plan: ExplainPlan, selected: string | null = null): Wrapper {
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: catalog } });
  wrapper = mount(PlanTree, {
    props: { plan, widthBy: 'time', selected, canOpenTable: true },
    global: { plugins: [i18n] },
    attachTo: document.body,
  });
  return wrapper;
}

const grid = (w: Wrapper) => w.get('[role="treegrid"]');
const rows = (w: Wrapper) => w.findAll('[role="row"][aria-level]');
const active = (w: Wrapper): string | undefined => grid(w).attributes('aria-activedescendant');

async function press(w: Wrapper, key: string): Promise<void> {
  await grid(w).trigger('keydown', { key });
  await nextTick();
}

describe('the plan tree', () => {
  it('renders 5,000 rows with fewer than 100 in the DOM', async () => {
    const w = render(bigPlan(5_000));
    await nextTick();
    expect(grid(w).attributes('aria-rowcount')).toBe('5001');
    const shown = rows(w).length;
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThan(100);
  });

  it('scrolls itself, so the focusable treegrid is the scroll region the keyboard reaches (axe)', async () => {
    const w = render(bigPlan(5_000));
    await nextTick();
    const el = grid(w).element as HTMLElement;
    expect(el.tabIndex).toBe(0);
    el.scrollTop = 40 * 2_000;
    el.dispatchEvent(new Event('scroll'));
    await nextTick();
    const first = Math.min(...rows(w).map((row) => Number(row.attributes('aria-rowindex'))));
    expect(first).toBeGreaterThan(1_900);
  });

  it('leads each step with a small icon, and tints the slowest step red with a red bar (UI-27, board NebPlan)', async () => {
    const w = render(analyzedPlan());
    await nextTick();
    const hot = w.get('[data-hottest="true"]');
    expect(hot.classes()).toContain('bg-danger');
    const row = w.findAll('[role="row"][aria-level]').find((r) => r.find('[data-hottest="true"]').exists());
    expect(row?.classes()).toContain('bg-danger-soft');
    // A small icon, not a tile (UI design pass "Icon tiles").
    expect(w.find('[data-testid="query.plan.row.n3"] svg.size-4').exists()).toBe(true);
    expect(w.find('[data-testid="query.plan.row.n3"] [data-slot="icon-tile"]').exists()).toBe(false);
  });

  it('leads each step with what it does, in words, then its rows (UI-15)', async () => {
    const w = render(analyzedPlan());
    await nextTick();
    const scan = w.get('[data-testid="query.plan.row.n3"]');
    expect(scan.attributes('aria-level')).toBe('3');
    expect(w.get('[data-testid="query.plan.words.n3"]').text()).toBe('Read every row of public.orders');
    // The engine's name stays as the tooltip; loops, times and costs are in the details panel.
    expect(w.get('[data-testid="query.plan.words.n3"]').attributes('title')).toBe('Seq Scan');
    expect(scan.text()).toContain('48,000 rows');
    expect(scan.text()).not.toContain('Seq Scan');
    expect(w.get('[data-testid="query.plan.words.n1"]').text()).toBe('Sort the rows');
  });

  it('moves, expands and collapses from the keyboard, and selects on Enter', async () => {
    const w = render(analyzedPlan(), 'n1');
    await nextTick();
    expect(rows(w)).toHaveLength(4);
    expect(active(w)).toMatch(/n1$/);

    await press(w, 'ArrowDown');
    expect(active(w)).toMatch(/n2$/);
    expect(w.get('[data-testid="query.plan.row.n2"]').attributes('aria-expanded')).toBe('true');

    await press(w, 'ArrowLeft');
    expect(rows(w)).toHaveLength(2);
    expect(w.get('[data-testid="query.plan.row.n2"]').attributes('aria-expanded')).toBe('false');
    await press(w, 'ArrowRight');
    expect(rows(w)).toHaveLength(4);
    await press(w, 'ArrowRight');
    expect(active(w)).toMatch(/n3$/);

    // A leaf's ← goes to its parent.
    await press(w, 'ArrowLeft');
    expect(active(w)).toMatch(/n2$/);

    await press(w, 'End');
    expect(active(w)).toMatch(/n4$/);
    await press(w, 'Home');
    expect(active(w)).toMatch(/n1$/);

    await press(w, 'ArrowDown');
    await press(w, 'Enter');
    expect(w.emitted('select')).toEqual([['n2']]);
  });

  it('marks the selected row', async () => {
    const w = render(analyzedPlan(), 'n3');
    await nextTick();
    expect(w.get('[data-testid="query.plan.row.n3"]').attributes('aria-selected')).toBe('true');
    expect(w.get('[data-testid="query.plan.row.n1"]').attributes('aria-selected')).toBe('false');
  });

  it('keeps the page background under the pills of the selected row', async () => {
    // The selected row's surface under the warning tint can drop the pill's text below 4.5:1 (Solarized dark:
    // 4.31:1); over the page background, as on every other row, the theme check holds it to 4.5:1.
    const w = render(
      analyzedPlan([
        { nodeId: 'n3', kind: 'seqScanLarge', ratio: null },
        { nodeId: 'n2', kind: 'estimateMiss', ratio: 40 },
      ]),
      'n3',
    );
    await nextTick();
    const pill = (id: string) => w.get(`[data-testid="query.plan.highlight.${id}"]`).element;
    for (const id of ['n3.seqScanLarge', 'n2.estimateMiss'])
      expect(pill(id).classList.contains('bg-warning-soft')).toBe(true);
    expect(pill('n3.seqScanLarge').parentElement!.classList.contains('bg-background')).toBe(true);
    expect(pill('n2.estimateMiss').parentElement!.classList.contains('bg-background')).toBe(false);
  });

  it('gives highlight pills text, not colour alone', async () => {
    const w = render(
      analyzedPlan([
        { nodeId: 'n3', kind: 'seqScanLarge', ratio: null },
        { nodeId: 'n2', kind: 'estimateMiss', ratio: 40 },
        { nodeId: 'n4', kind: 'manyLoops', ratio: null },
        { nodeId: 'n1', kind: 'sortSpill', ratio: null },
      ]),
    );
    await nextTick();
    const pill = (id: string) => w.get(`[data-testid="query.plan.highlight.${id}"]`).text();
    expect(pill('n3.seqScanLarge')).toBe(catalog.query.plan.highlight.seqScanLarge);
    expect(pill('n2.estimateMiss')).toBe('Estimate off ×40');
    expect(pill('n4.manyLoops')).toBe(catalog.query.plan.highlight.manyLoops);
    expect(pill('n1.sortSpill')).toBe(catalog.query.plan.highlight.sortSpill);
  });
});
