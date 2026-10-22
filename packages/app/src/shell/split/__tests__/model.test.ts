import {
  ConnectionTabsSchema,
  EDITOR_GROUPS_MAX,
  type ConnectionTabs,
  type EditorSplit,
  type TabState,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  across,
  activate,
  closePane,
  insertTab,
  moveTab,
  paneById,
  paneOf,
  panes,
  pinFirst,
  prune,
  removeTab,
  replaceTab,
  resize,
  restore,
  saved,
  single,
  split,
  tabOrder,
  tooSmall,
  type Edge,
  type Layout,
  type Pane,
} from '../model';

// WP 5.14 (plan §2.2): the layout tree over the contract's EditorSplit.

const tab = (id: string): TabState => ({
  id,
  type: 'query',
  title: id,
  connectionId: 'c1',
  pinned: false,
  payload: null,
});
const bucket = (ids: string[], extra: Partial<ConnectionTabs> = {}): ConnectionTabs => ({
  connectionId: 'c1',
  tabs: ids.map(tab),
  activeTabId: ids[0] ?? null,
  database: null,
  schema: null,
  ...extra,
});
const group = (id: string, tabIds: string[]): EditorSplit => ({
  kind: 'group',
  id,
  tabIds,
  activeTabId: tabIds[0] ?? null,
});
const row = (children: EditorSplit[], direction: 'row' | 'column' = 'row'): EditorSplit => ({
  kind: 'split',
  direction,
  sizes: children.map(() => 1 / children.length),
  children,
});
/** The tree's shape: pane ids and directions only. */
const shape = (node: EditorSplit, names: Map<string, string>): unknown =>
  node.kind === 'group'
    ? (names.get(node.id) ?? node.id)
    : { [node.direction]: node.children.map((child) => shape(child, names)) };
const named = (layout: Layout, ...names: string[]): Map<string, string> =>
  new Map(panes(layout.root).map((pane, i) => [pane.id, names[i] ?? pane.id]));
const sizesOf = (layout: Layout): number[] => (layout.root.kind === 'split' ? layout.root.sizes : [1]);
const paneIds = (layout: Layout): string[] => panes(layout.root).map((pane) => pane.id);
const tabsOf = (layout: Layout): string[][] => panes(layout.root).map((pane) => pane.tabIds);

/** Splits `paneId` and returns the new layout, failing the test when the split is refused. */
function splitOk(layout: Layout, paneId: string, edge: Edge, tabId: string | null = null): Layout {
  const result = split(layout, paneId, edge, tabId);
  if (!result) throw new Error('split refused');
  return result.layout;
}

describe('single and restore', () => {
  it('a v1 bucket becomes one pane holding its tabs in order, with its active tab', () => {
    const layout = restore(bucket(['a', 'b', 'c'], { activeTabId: 'b' }));
    expect(tabsOf(layout)).toEqual([['a', 'b', 'c']]);
    expect(panes(layout.root)[0]?.activeTabId).toBe('b');
    expect(layout.activeGroupId).toBe(paneIds(layout)[0]);
  });

  it('an empty bucket has one empty pane', () => {
    const layout = single([], null);
    expect(tabsOf(layout)).toEqual([[]]);
    expect(panes(layout.root)[0]?.activeTabId).toBeNull();
  });

  it('a valid saved layout comes back as saved', () => {
    const groups = { root: row([group('p1', ['a']), group('p2', ['b', 'c'])]), activeGroupId: 'p2' };
    expect(restore(bucket(['a', 'b', 'c'], { groups }))).toEqual(groups);
  });

  it('a layout that breaks the contract becomes one pane holding every tab, without throwing', () => {
    let deep: EditorSplit = group('g0', ['a', 'b', 'c']);
    for (let i = 1; i < 10_000; i++) deep = row([deep, group(`g${i}`, [])]);
    const broken: Layout[] = [
      { root: row([group('p1', ['a', 'b']), group('p2', ['b', 'c'])]), activeGroupId: 'p1' },
      { root: row([group('p1', ['a']), group('p2', ['b'])]), activeGroupId: 'p1' },
      {
        root: row(['a', 'b', 'c', 'd', 'e'].map((id, i) => group(`p${i}`, id < 'd' ? [id] : []))),
        activeGroupId: 'p0',
      },
      { root: deep, activeGroupId: 'g0' },
      { root: group('p1', ['a', 'b', 'c']), activeGroupId: 'nope' },
    ];
    for (const groups of broken) {
      const layout = restore(bucket(['a', 'b', 'c'], { groups }));
      expect(tabsOf(layout)).toEqual([['a', 'b', 'c']]);
    }
  });
});

describe('split', () => {
  it('right of the only pane gives a row of two halves, and the new pane is active', () => {
    const start = single(['a', 'b'], 'a');
    const result = split(start, paneIds(start)[0] as string, 'right', null);
    expect(result).not.toBeNull();
    const layout = result?.layout as Layout;
    expect(shape(layout.root, named(layout, 'p1', 'p2'))).toEqual({ row: ['p1', 'p2'] });
    expect(sizesOf(layout)).toEqual([0.5, 0.5]);
    expect(layout.activeGroupId).toBe(result?.paneId);
    expect(tabsOf(layout)).toEqual([['a', 'b'], []]);
  });

  it('beside a pane in a row of the same direction adds a sibling taking half its share', () => {
    let layout = single(['a'], 'a');
    const [p1] = paneIds(layout) as [string];
    layout = splitOk(layout, p1, 'right');
    layout = splitOk(layout, p1, 'right');
    expect(shape(layout.root, named(layout, 'p1', 'new', 'p2'))).toEqual({ row: ['p1', 'new', 'p2'] });
    expect(sizesOf(layout)).toEqual([0.25, 0.25, 0.5]);
  });

  it('down of a pane in a row wraps it in a column; left and top put the new pane first', () => {
    let layout = single(['a'], 'a');
    const [p1] = paneIds(layout) as [string];
    layout = splitOk(layout, p1, 'right');
    const p2 = paneIds(layout)[1] as string;
    layout = splitOk(layout, p2, 'bottom');
    expect(shape(layout.root, named(layout, 'p1', 'p2', 'p3'))).toEqual({
      row: ['p1', { column: ['p2', 'p3'] }],
    });
    layout = splitOk(layout, p1, 'top');
    expect(shape(layout.root, named(layout, 'p4', 'p1', 'p2', 'p3'))).toEqual({
      row: [{ column: ['p4', 'p1'] }, { column: ['p2', 'p3'] }],
    });
  });

  it('moves the given tab into the new pane as its front tab', () => {
    const start = single(['a', 'b'], 'a');
    const result = split(start, paneIds(start)[0] as string, 'right', 'b');
    const layout = result?.layout as Layout;
    expect(tabsOf(layout)).toEqual([['a'], ['b']]);
    expect(paneOf(layout, 'b')?.activeTabId).toBe('b');
    expect(paneOf(layout, 'b')?.id).toBe(result?.paneId);
  });

  it(`refuses a pane past ${EDITOR_GROUPS_MAX}, and an unknown pane`, () => {
    let layout = single(['a'], 'a');
    const [p1] = paneIds(layout) as [string];
    for (let i = 1; i < EDITOR_GROUPS_MAX; i++) layout = splitOk(layout, p1, 'right');
    expect(paneIds(layout)).toHaveLength(EDITOR_GROUPS_MAX);
    expect(split(layout, p1, 'bottom', null)).toBeNull();
    expect(split(single([], null), 'nope', 'right', null)).toBeNull();
  });
});

describe('moving, removing and closing', () => {
  const twoPanes = (): { layout: Layout; p1: string; p2: string } => {
    const start = single(['a', 'b', 'c'], 'a');
    const p1 = paneIds(start)[0] as string;
    const result = split(start, p1, 'right', 'c') as { layout: Layout; paneId: string };
    return { layout: result.layout, p1, p2: result.paneId };
  };

  it('moveTab puts the tab at an index of another pane, makes it front there, and activates that pane', () => {
    const { layout, p1, p2 } = twoPanes();
    const moved = moveTab(activate(layout, p1), 'a', p2, 0);
    expect(tabsOf(moved)).toEqual([['b'], ['a', 'c']]);
    expect(paneOf(moved, 'a')?.activeTabId).toBe('a');
    expect(moved.activeGroupId).toBe(p2);
    expect(panes(moved.root)[0]?.activeTabId).toBe('b');
  });

  it('moveTab reorders within a pane, leaving its front tab and the active pane as they were', () => {
    const { layout, p1, p2 } = twoPanes();
    const moved = moveTab(layout, 'b', p1, 0);
    expect(tabsOf(moved)).toEqual([['b', 'a'], ['c']]);
    expect(paneOf(moved, 'a')?.activeTabId).toBe('a');
    expect(moved.activeGroupId).toBe(p2);
  });

  it('replaceTab puts a new id in the old one’s place, keeping its pane and its front state', () => {
    const { layout } = twoPanes();
    const replaced = replaceTab(layout, 'a', 'z');
    expect(tabsOf(replaced)).toEqual([['z', 'b'], ['c']]);
    expect(paneOf(replaced, 'z')?.activeTabId).toBe('z');
    expect(replaceTab(layout, 'nope', 'z')).toEqual(layout);
    expect(replaceTab(layout, 'a', 'c')).toEqual(layout);
  });

  it("a pane that loses its last tab closes, and its share goes to the rest; the only pane doesn't", () => {
    const { layout, p1 } = twoPanes();
    const closed = removeTab(layout, 'c');
    expect(paneIds(closed)).toEqual([p1]);
    expect(closed.root.kind).toBe('group');
    expect(closed.activeGroupId).toBe(p1);
    const other = twoPanes();
    expect(paneIds(moveTab(other.layout, 'c', other.p1))).toEqual([other.p1]);
    const alone = removeTab(removeTab(removeTab(single(['a', 'b', 'c'], 'a'), 'a'), 'b'), 'c');
    expect(tabsOf(alone)).toEqual([[]]);
  });

  it('removing the front tab makes the one now at its index front, else the one before it', () => {
    const layout = single(['a', 'b', 'c'], 'b');
    expect(paneOf(removeTab(layout, 'b'), 'c')?.activeTabId).toBe('c');
    expect(
      paneOf(removeTab(activate(layout, paneIds(layout)[0] as string, 'c'), 'c'), 'b')?.activeTabId,
    ).toBe('b');
    expect(paneOf(removeTab(layout, 'a'), 'b')?.activeTabId).toBe('b');
  });

  it('closing a pane appends its tabs to the pane before it, else the one after; the last pane stays', () => {
    let layout = single(['a', 'b', 'c'], 'a');
    const p1 = paneIds(layout)[0] as string;
    const r2 = split(layout, p1, 'right', 'b') as { layout: Layout; paneId: string };
    const r3 = split(r2.layout, r2.paneId, 'right', 'c') as { layout: Layout; paneId: string };
    layout = r3.layout;
    expect(tabsOf(closePane(layout, r2.paneId))).toEqual([['a', 'b'], ['c']]);
    expect(tabsOf(closePane(layout, p1))).toEqual([['b', 'a'], ['c']]);
    const closed = closePane(layout, r3.paneId);
    expect(closed.activeGroupId).toBe(r2.paneId);
    const one = single(['a'], 'a');
    expect(closePane(one, paneIds(one)[0] as string)).toEqual(one);
  });

  it('insertTab adds at an index, gives an empty pane its front tab, and ignores a tab already placed', () => {
    const layout = single(['a', 'b'], 'a');
    const p1 = paneIds(layout)[0] as string;
    expect(tabsOf(insertTab(layout, p1, 'x', 1))).toEqual([['a', 'x', 'b']]);
    expect(paneOf(insertTab(layout, p1, 'x'), 'x')?.activeTabId).toBe('a');
    const empty = single([], null);
    const filled = insertTab(empty, paneIds(empty)[0] as string, 'x');
    expect(panes(filled.root)[0]?.activeTabId).toBe('x');
    expect(tabsOf(insertTab(layout, p1, 'b'))).toEqual([['a', 'b']]);
  });
});

describe('normal form, sizes, pins and pruning', () => {
  it('flattens a column inside a column and scales its sizes', () => {
    const nested: Layout = {
      root: row(
        [
          group('p1', ['a']),
          {
            kind: 'split',
            direction: 'column',
            sizes: [0.5, 0.5],
            children: [group('p2', ['b']), group('p3', ['c'])],
          },
        ],
        'column',
      ),
      activeGroupId: 'p1',
    };
    const flat = restore(bucket(['a', 'b', 'c'], { groups: nested }));
    expect(shape(flat.root, new Map())).toEqual({ column: ['p1', 'p2', 'p3'] });
    expect(sizesOf(flat)).toEqual([0.5, 0.25, 0.25]);
  });

  it('removing the last pane of a column keeps the column’s share with what is left', () => {
    const layout: Layout = {
      root: {
        kind: 'split',
        direction: 'row',
        sizes: [0.3, 0.7],
        children: [group('p1', ['a']), row([group('p2', ['b']), group('p3', ['c'])], 'column')],
      },
      activeGroupId: 'p3',
    };
    const after = removeTab(layout, 'c');
    expect(shape(after.root, new Map())).toEqual({ row: ['p1', 'p2'] });
    expect(sizesOf(after)).toEqual([0.3, 0.7]);
    expect(after.activeGroupId).toBe('p2');
  });

  it('resize sets the sizes of the split at a path, as fractions, and ignores a mismatch', () => {
    const layout: Layout = {
      root: row([group('p1', ['a']), row([group('p2', ['b']), group('p3', ['c'])], 'column')]),
      activeGroupId: 'p1',
    };
    expect(sizesOf(resize(layout, [], [40, 60]))).toEqual([0.4, 0.6]);
    const inner = resize(layout, [1], [1, 3]).root as Extract<EditorSplit, { kind: 'split' }>;
    expect((inner.children[1] as Extract<EditorSplit, { kind: 'split' }>).sizes).toEqual([0.25, 0.75]);
    expect(resize(layout, [], [1, 2, 3])).toEqual(layout);
    expect(resize(layout, [0], [1, 1])).toEqual(layout);
  });

  it('pinFirst puts pinned tabs first in each pane, keeping their order', () => {
    const layout = single(['a', 'b', 'c', 'd'], 'a');
    expect(tabsOf(pinFirst(layout, (id) => id === 'c' || id === 'd'))).toEqual([['c', 'd', 'a', 'b']]);
  });

  it('prune keeps only the given tabs, drops emptied panes, and is null when nothing is left', () => {
    const layout: Layout = {
      root: row([group('p1', ['a', 'b']), group('p2', ['c']), group('p3', [])]),
      activeGroupId: 'p1',
    };
    const kept = prune(layout, new Set(['c']));
    expect(tabsOf(kept as Layout)).toEqual([['c']]);
    expect(kept?.activeGroupId).toBe('p2');
    expect(prune(layout, new Set())).toBeNull();
  });

  it('paneById finds a pane anywhere in the tree, and nothing for an id it lacks', () => {
    const layout: Layout = {
      root: row([group('p1', ['a']), row([group('p2', ['b']), group('p3', ['c'])], 'column')]),
      activeGroupId: 'p1',
    };
    expect(paneById(layout, 'p3')?.tabIds).toEqual(['c']);
    expect(paneById(layout, 'nope')).toBeNull();
  });

  it('saved is undefined for one pane; tabOrder and across read the tree in reading order', () => {
    expect(saved(single(['a'], 'a'))).toBeUndefined();
    const layout: Layout = {
      root: row([group('p1', ['a']), row([group('p2', ['b', 'd']), group('p3', ['c'])], 'column')]),
      activeGroupId: 'p1',
    };
    expect(saved(layout)).toEqual(layout);
    expect(tabOrder(layout)).toEqual(['a', 'b', 'd', 'c']);
    expect(across(layout.root)).toEqual({ columns: 2, rows: 2 });
    expect(across(group('p1', []))).toEqual({ columns: 1, rows: 1 });
  });
});

describe('tooSmall (plan §2.9)', () => {
  const sideBySide: EditorSplit = row([
    group('p1', ['a']),
    row([group('p2', ['b']), group('p3', ['c'])], 'column'),
  ]);
  it('is true under 280 px per pane side by side or 160 px per pane stacked', () => {
    expect(tooSmall(sideBySide, 1000, 600)).toBe(false);
    expect(tooSmall(sideBySide, 559, 600)).toBe(true);
    expect(tooSmall(sideBySide, 560, 320)).toBe(false);
    expect(tooSmall(sideBySide, 560, 319)).toBe(true);
  });
  it('is false for one pane, and for a view not measured yet', () => {
    expect(tooSmall(group('p1', ['a']), 100, 100)).toBe(false);
    expect(tooSmall(sideBySide, 0, 0)).toBe(false);
  });
});

describe('every sequence keeps the contract (Review Focus 2)', () => {
  /** mulberry32: a seeded generator, so a failure reproduces. */
  function random(seed: number): () => number {
    let state = seed;
    return () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  /** The paths of every split in the tree, for resize. */
  const splitPaths = (node: EditorSplit, path: number[] = []): number[][] =>
    node.kind === 'group'
      ? []
      : [path, ...node.children.flatMap((child, i) => splitPaths(child, [...path, i]))];
  const EDGES: Edge[] = ['left', 'right', 'top', 'bottom'];

  it('500 seeded runs of 40 random steps each', () => {
    /** How many checked steps had each number of panes: the runs must reach every size. */
    const seen = new Map<number, number>();
    for (let run = 0; run < 500; run++) {
      const next = random(run + 1);
      const pick = <T>(list: readonly T[]): T | undefined => list[Math.floor(next() * list.length)];
      let pool: string[] = ['t0', 't1'];
      let layout = single(pool, 't0');
      let counter = 2;
      for (let step = 0; step < 40; step++) {
        const all = panes(layout.root);
        const pane = pick(all) as Pane;
        const someTab = pick(pool);
        switch (Math.floor(next() * 9)) {
          case 0: {
            const id = `t${counter++}`;
            pool = [...pool, id];
            layout = insertTab(layout, layout.activeGroupId, id);
            break;
          }
          case 1:
            if (someTab) {
              pool = pool.filter((id) => id !== someTab);
              layout = removeTab(layout, someTab);
            }
            break;
          case 2:
            if (someTab) layout = moveTab(layout, someTab, pane.id, Math.floor(next() * 4));
            break;
          case 3:
            layout =
              split(layout, pane.id, pick(EDGES) as Edge, next() < 0.5 ? null : (someTab ?? null))?.layout ??
              layout;
            break;
          case 4:
            layout = closePane(layout, pane.id);
            break;
          case 5: {
            const path = pick(splitPaths(layout.root));
            if (path)
              layout = resize(
                layout,
                path,
                [next() + 0.01, next() + 0.01, next() + 0.01, next() + 0.01].slice(0, 2),
              );
            break;
          }
          case 6:
            layout = pinFirst(layout, () => next() < 0.3);
            break;
          case 7: {
            const keep = new Set(pool.filter(() => next() < 0.7));
            const pruned = prune(layout, keep);
            pool = pruned ? pool.filter((id) => keep.has(id)) : [];
            layout = pruned ?? single([], null);
            break;
          }
          default:
            layout = activate(layout, pane.id, pick(pane.tabIds));
        }
        const context = `run ${run} step ${step}`;
        const active = panes(layout.root).find((p) => p.id === layout.activeGroupId);
        const groups = saved(layout);
        const parsed = ConnectionTabsSchema.safeParse({
          ...bucket(pool),
          activeTabId: active?.activeTabId ?? null,
          ...(groups ? { groups } : {}),
        });
        expect(parsed.success, `${context}: ${JSON.stringify(parsed.error?.issues)}`).toBe(true);
        expect(panes(layout.root).length, context).toBeLessThanOrEqual(EDITOR_GROUPS_MAX);
        expect([...tabOrder(layout)].sort(), context).toEqual([...pool].sort());
        expect(active, context).toBeDefined();
        for (const p of panes(layout.root))
          expect(p.activeTabId === null, context).toBe(p.tabIds.length === 0);
        const count = panes(layout.root).length;
        seen.set(count, (seen.get(count) ?? 0) + 1);
      }
    }
    for (let count = 1; count <= EDITOR_GROUPS_MAX; count++)
      expect(seen.get(count) ?? 0).toBeGreaterThan(100);
    // 20,000 schema checks: seconds, more on a busy machine.
  }, 30_000);
});
