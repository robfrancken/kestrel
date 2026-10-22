import type { ExplainPlan } from '@suite/contracts';
import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { nextTick } from 'vue';
import { createI18n } from 'vue-i18n';

import catalog from '#app/applets/database/features/query/locales/en.json';
import PlanFlame from '../components/PlanFlame.vue';
import { FLAME_MIN_PX, FLAME_ROW, flameRects, type FlameRect } from '../flame';
import { analyzedPlan, node, plan } from './fixtures';

// WP 5.9 plan Task F2a: the flame layout (an icicle: children split their parent's width by their share) and the
// flame graph's keyboard.

const byId = (rects: FlameRect[], id: string): FlameRect => {
  const rect = rects.find((r) => r.id === id);
  if (!rect) throw new Error(`no rect ${id}`);
  return rect;
};

describe('flameRects', () => {
  it('lays steps out in tree order, a row per depth', () => {
    const rects = flameRects(analyzedPlan().root, 'time', 1_000);
    expect(rects.map((r) => [r.id, r.depth, r.y])).toEqual([
      ['n1', 0, 0],
      ['n2', 1, FLAME_ROW],
      ['n3', 2, 2 * FLAME_ROW],
      ['n4', 2, 2 * FLAME_ROW],
    ]);
    expect(byId(rects, 'n1')).toMatchObject({ x: 0, w: 1_000 });
  });

  it('gives children widths that sum to the parent’s when they account for all of it', () => {
    const root = node('a', { actualTimeMs: 100 }, [
      node('b', { actualTimeMs: 60 }),
      node('c', { actualTimeMs: 40 }),
    ]);
    const rects = flameRects(root, 'time', 500);
    expect(byId(rects, 'b')).toMatchObject({ x: 0, w: 300 });
    expect(byId(rects, 'c')).toMatchObject({ x: 300, w: 200 });
    expect(byId(rects, 'b').w + byId(rects, 'c').w).toBe(byId(rects, 'a').w);
  });

  it('leaves the parent’s own time as a gap, and never lets children overflow it', () => {
    const partial = flameRects(
      node('a', { actualTimeMs: 100 }, [node('b', { actualTimeMs: 25 })]),
      'time',
      400,
    );
    expect(byId(partial, 'b').w).toBe(100);
    // Children whose numbers add up to more than their parent's share it out.
    const over = flameRects(
      node('a', { totalCost: 10 }, [node('b', { totalCost: 30 }), node('c', { totalCost: 10 })]),
      'cost',
      400,
    );
    expect(byId(over, 'b').w + byId(over, 'c').w).toBe(400);
  });

  it('merges children narrower than a pixel into one "+N" rect that stays visible', () => {
    const rects = flameRects(
      node('a', { actualTimeMs: 100 }, [
        node('b', { actualTimeMs: 100 }, [node('d', { actualTimeMs: 100 })]),
        node('c', { actualTimeMs: 0 }, [node('e', { actualTimeMs: 0 })]),
        node('f', { actualTimeMs: 0 }),
      ]),
      'time',
      300,
    );
    const merged = rects.filter((r) => r.merged > 0);
    expect(merged).toEqual([
      expect.objectContaining({ id: 'a+', node: null, merged: 2, depth: 1, w: FLAME_MIN_PX }),
    ]);
    // What a merged rect stands for isn't drawn.
    expect(rects.map((r) => r.id)).toEqual(['a', 'b', 'd', 'a+']);
  });

  it('splits a parent evenly between children when the plan has no numbers to go by', () => {
    const rects = flameRects(node('a', {}, [node('b'), node('c')]), 'cost', 200);
    expect(byId(rects, 'b')).toMatchObject({ x: 0, w: 100 });
    expect(byId(rects, 'c')).toMatchObject({ x: 100, w: 100 });
  });

  it('re-lays out when switching to cost', () => {
    const p = analyzedPlan();
    const byTime = byId(flameRects(p.root, 'time', 1_000), 'n3').w;
    const byCost = byId(flameRects(p.root, 'cost', 1_000), 'n3').w;
    // Each level's share of its parent multiplies out to the step's share of the root.
    expect(byTime).toBeCloseTo((1_000 * 22.4) / 61.2);
    expect(byCost).toBeCloseTo((1_000 * 1_100) / 1_520);
  });
});

describe('the flame graph', () => {
  type Wrapper = ReturnType<typeof mount<typeof PlanFlame>>;
  let wrapper: Wrapper | null = null;
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    document.body.innerHTML = '';
  });

  function render(p: ExplainPlan, selected: string | null = null): Wrapper {
    const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: catalog } });
    wrapper = mount(PlanFlame, {
      props: { plan: p, widthBy: 'time', selected },
      global: { plugins: [i18n] },
      attachTo: document.body,
    });
    return wrapper;
  }

  const tree = (w: Wrapper) => w.get('[role="tree"]');
  const active = (w: Wrapper): string | undefined => tree(w).attributes('aria-activedescendant');
  async function press(w: Wrapper, key: string): Promise<void> {
    await tree(w).trigger('keydown', { key });
    await nextTick();
  }

  it('draws each step as a tree item in an SVG, with its text', async () => {
    const w = render(analyzedPlan([{ nodeId: 'n3', kind: 'seqScanLarge', ratio: null }]));
    await nextTick();
    expect(tree(w).element.tagName.toLowerCase()).toBe('svg');
    const items = w.findAll('[role="treeitem"]');
    expect(items.map((i) => i.attributes('data-testid'))).toEqual([
      'query.plan.flame.n1',
      'query.plan.flame.n2',
      'query.plan.flame.n3',
      'query.plan.flame.n4',
    ]);
    const scan = w.get('[data-testid="query.plan.flame.n3"]');
    expect(scan.attributes('aria-level')).toBe('3');
    expect(scan.attributes('aria-label')).toContain('Seq Scan');
    expect(scan.attributes('data-highlighted')).toBe('true');
    expect(w.html()).not.toContain('foreignObject');
  });

  it('moves between rects with the tree’s keys, and selects on Enter', async () => {
    const w = render(analyzedPlan(), 'n1');
    await nextTick();
    expect(active(w)).toMatch(/n1$/);
    await press(w, 'ArrowDown');
    expect(active(w)).toMatch(/n2$/);
    await press(w, 'ArrowRight');
    expect(active(w)).toMatch(/n3$/);
    await press(w, 'ArrowDown');
    expect(active(w)).toMatch(/n4$/);
    await press(w, 'ArrowLeft');
    expect(active(w)).toMatch(/n2$/);
    await press(w, 'End');
    expect(active(w)).toMatch(/n4$/);
    await press(w, 'Home');
    expect(active(w)).toMatch(/n1$/);
    await press(w, 'ArrowUp');
    expect(active(w)).toMatch(/n1$/);
    await press(w, 'ArrowDown');
    await press(w, 'Enter');
    expect(w.emitted('select')).toEqual([['n2']]);
  });

  it('labels a merged rect with how many steps it holds', async () => {
    const p = plan(
      node('a', { totalCost: 100 }, [node('b', { totalCost: 100 }), node('c', { totalCost: 0 })]),
    );
    const w = render(p);
    await nextTick();
    const merged = w.get('[data-testid="query.plan.flame.a+"]');
    expect(merged.attributes('aria-label')).toBe('1 more step');
  });
});
