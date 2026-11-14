import type { ObjectKind, ObjectRef, SchemaNode } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { defineFeature } from '#app/shell/types';
import { scopesToLoad, substringMatcher } from '../composables/filter';
import { buildRows, defaultAction, groupKinds, type TreeRow } from '../composables/tree-model';
import { createTypeahead } from '../composables/typeahead';
import { scopeKey, type Scope } from '../stores/explorer';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  eventually,
  mountExplorer,
  openInExplorer,
  settle,
  testIds,
  typeInto,
  waitFor,
  type TestApp,
  useLayoutStub,
} from './helpers';

// WP 2.1 items 2–4: the object tree, the filter box and the default actions.

const PG_KINDS: ObjectKind[] = [
  'database',
  'schema',
  'table',
  'partition',
  'view',
  'materializedView',
  'foreignTable',
  'function',
  'procedure',
  'trigger',
  'sequence',
  'type',
  'index',
];

const ref = (name: string, kind: ObjectKind, schema = 'public'): ObjectRef => ({
  connectionId: 'c',
  database: 'shop',
  schema,
  name,
  kind,
});
const node = (name: string, kind: ObjectKind, parentName?: string): SchemaNode => ({
  ref: ref(name, kind),
  ...(parentName ? { parentName } : {}),
});
const publicScope: Scope = {
  key: scopeKey('shop', 'public'),
  database: 'shop',
  schema: 'public',
  kind: 'schema',
  label: 'public',
  isSystem: false,
};

function rows(
  nodes: SchemaNode[],
  options: { open?: Record<string, boolean>; filter?: string } = {},
): TreeRow[] {
  return buildRows({
    scopes: [publicScope],
    objects: new Map([[publicScope.key, nodes]]),
    loading: new Set(),
    errors: new Map(),
    isOpen: (id, fallback) => options.open?.[id] ?? (id === publicScope.key ? true : fallback),
    kinds: groupKinds(PG_KINDS),
    match: options.filter ? substringMatcher(options.filter) : null,
  });
}
const ids = (list: TreeRow[]): string[] => list.map((r) => r.id);

describe('tree model', () => {
  it('groups objects by kind in the engine order, with counts, and leaves out empty kinds', () => {
    const open = { 'group.public.view': true, 'group.public.function': true, 'group.public.sequence': true };
    const list = rows(
      [
        node('seq', 'sequence'),
        node('orders', 'table'),
        node('v', 'view'),
        node('addresses', 'table'),
        node('f', 'function'),
      ],
      { open },
    );
    const groups = list.filter((r) => r.type === 'group');
    expect(groups.map((g) => [g.type === 'group' && g.kind, g.type === 'group' && g.count])).toEqual([
      ['table', 2],
      ['view', 1],
      ['function', 1],
      ['sequence', 1],
    ]);
    expect(ids(list).slice(0, 4)).toEqual([
      'schema.public',
      'group.public.table',
      'table.public.addresses',
      'table.public.orders',
    ]);
  });

  it('lists the tables and folds every other kind into one row with their counts (UI-4a)', () => {
    const nodes = [
      node('orders', 'table'),
      node('v1', 'view'),
      node('v2', 'view'),
      node('f', 'function'),
      node('seq', 'sequence'),
    ];
    const list = rows(nodes);
    expect(ids(list)).toEqual(['schema.public', 'group.public.table', 'table.public.orders', 'more.public']);
    expect(list.at(-1)).toMatchObject({
      type: 'more',
      depth: 1,
      groups: [
        { id: 'group.public.view', kind: 'view', count: 2 },
        { id: 'group.public.function', kind: 'function', count: 1 },
        { id: 'group.public.sequence', kind: 'sequence', count: 1 },
      ],
    });
    // One of them open: each kind is a group again, the closed ones too.
    expect(ids(rows(nodes, { open: { 'group.public.function': true } })).slice(3)).toEqual([
      'group.public.view',
      'group.public.function',
      'function.public.f',
      'group.public.sequence',
    ]);
    // While filtering every group opens.
    expect(ids(rows(nodes, { filter: 'v' }))).toEqual([
      'schema.public',
      'group.public.view',
      'view.public.v1',
      'view.public.v2',
    ]);
  });

  it('puts partitions under their parent table, closed until the table is opened', () => {
    const nodes = [node('events', 'table'), node('events_2025', 'partition', 'events'), node('t', 'table')];
    expect(ids(rows(nodes))).toEqual([
      'schema.public',
      'group.public.table',
      'table.public.events',
      'table.public.t',
    ]);
    const opened = rows(nodes, { open: { 'table.public.events': true } });
    expect(ids(opened)).toEqual([
      'schema.public',
      'group.public.table',
      'table.public.events',
      'partition.public.events_2025',
      'table.public.t',
    ]);
    const partition = opened[3];
    expect(partition?.depth).toBe(3);
    expect(opened[2]?.type === 'object' && opened[2].expandable).toBe(true);
  });

  it('filters loaded names with highlights, keeping the parents of matching partitions', () => {
    const nodes = [
      node('orders', 'table'),
      node('customers', 'table'),
      node('events', 'table'),
      node('events_order', 'partition', 'events'),
      node('v', 'view'),
    ];
    const list = rows(nodes, { filter: 'ORD' });
    expect(ids(list)).toEqual([
      'schema.public',
      'group.public.table',
      'table.public.events',
      'partition.public.events_order',
      'table.public.orders',
    ]);
    const orders = list.find((r) => r.id === 'table.public.orders');
    expect(orders?.type === 'object' && orders.highlights).toEqual([0, 1, 2]);
    const group = list.find((r) => r.type === 'group');
    expect(group?.type === 'group' && group.count).toBe(2);
  });

  it('shows the groups of a single-database engine at the top level', () => {
    const root: Scope = {
      ...publicScope,
      key: scopeKey('main', null),
      kind: 'root',
      label: 'main',
      schema: null,
    };
    const list = buildRows({
      scopes: [root],
      objects: new Map([[root.key, [node('orders', 'table')]]]),
      loading: new Set(),
      errors: new Map(),
      isOpen: (_id, fallback) => fallback,
      kinds: groupKinds(['table', 'view', 'trigger', 'index']),
      match: null,
    });
    expect(list.map((r) => [r.id, r.depth])).toEqual([
      ['group.main.table', 0],
      ['table.main.orders', 1],
    ]);
  });
});

describe('default actions', () => {
  const exists = (ids: string[]) => (id: string) => ids.includes(id);
  it('opens tables, views and materialized views with tableBrowser.open when it exists', () => {
    for (const kind of ['table', 'view', 'materializedView'] as const)
      expect(defaultAction(ref('x', kind), exists(['tableBrowser.open', 'explorer.showDdl']))).toEqual({
        command: 'tableBrowser.open',
        args: { ref: ref('x', kind) },
      });
  });
  it('falls back to the DDL viewer, and always uses it for routines, triggers, sequences and types', () => {
    expect(defaultAction(ref('x', 'table'), exists(['explorer.showDdl']))?.command).toBe('explorer.showDdl');
    for (const kind of ['function', 'procedure', 'trigger', 'sequence', 'type'] as const)
      expect(defaultAction(ref('x', kind), exists(['tableBrowser.open', 'explorer.showDdl']))).toEqual({
        command: 'explorer.showDdl',
        args: { ref: ref('x', kind) },
      });
  });
});

describe('type-ahead', () => {
  it('finds the next label starting with the typed characters, and resets after a pause', () => {
    let now = 0;
    const find = createTypeahead(500, () => now);
    const labels = ['addresses', 'order_items', 'orders', 'payments'];
    expect(find('o', labels, 0)).toBe(1);
    expect(find('r', labels, 1)).toBe(1);
    expect(find('d', labels, 1)).toBe(1);
    now = 1000;
    expect(find('p', labels, 1)).toBe(3);
    now = 2000;
    expect(find('o', labels, 1)).toBe(2);
    expect(find('z', labels, 2)).toBeNull();
  });
});

// Component tests on the real shell and mock core.
useLayoutStub();
let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const tree = (): HTMLElement => byTestId('explorer.tree') as HTMLElement;
const press = (keyName: string, extra: KeyboardEventInit = {}): void => {
  tree().dispatchEvent(
    new KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true, ...extra }),
  );
};
const active = (): string | null => {
  const id = tree().getAttribute('aria-activedescendant');
  return id ? (document.getElementById(id)?.getAttribute('data-testid') ?? null) : null;
};

describe('object tree', () => {
  it('opens the current schema, loads others lazily, and shows groups with counts', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    // The tables, then every other kind in one line, which opens them all (UI-4a).
    await eventually(() =>
      expect(testIds('explorer.node.group.public.')).toEqual(['explorer.node.group.public.table']),
    );
    expect(byTestId('explorer.node.more.public')?.textContent).toContain('2 views');
    await click('explorer.node.more.public');
    await eventually(() =>
      expect(testIds('explorer.node.group.public.')).toEqual([
        'explorer.node.group.public.table',
        'explorer.node.group.public.view',
        'explorer.node.group.public.materializedView',
        'explorer.node.group.public.function',
        'explorer.node.group.public.procedure',
        'explorer.node.group.public.trigger',
        'explorer.node.group.public.sequence',
        'explorer.node.group.public.type',
      ]),
    );
    expect(byTestId('explorer.node.group.public.view')?.textContent).toContain('2');
    expect(byTestId('explorer.node.group.analytics.table')).toBeNull();
    await click('explorer.node.schema.analytics');
    await waitFor('explorer.node.table.analytics.page_views');
    expect(tree().getAttribute('role')).toBe('tree');
    expect(byTestId('explorer.node.table.public.orders')?.getAttribute('role')).toBe('treeitem');
    expect(byTestId('explorer.node.table.public.orders')?.getAttribute('aria-level')).toBe('3');
  });

  it('moves with the arrow keys, Home and End, expands and collapses, and finds by type-ahead', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    await waitFor('explorer.node.table.public.orders');
    tree().focus();
    press('Home');
    await settle();
    expect(active()).toBe('explorer.node.schema.analytics');
    press('ArrowDown');
    await settle();
    expect(active()).toBe('explorer.node.schema.public');
    press('ArrowLeft');
    await settle();
    expect(byTestId('explorer.node.group.public.table')).toBeNull();
    press('ArrowRight');
    await settle();
    await waitFor('explorer.node.group.public.table');
    press('ArrowRight');
    await settle();
    expect(active()).toBe('explorer.node.group.public.table');
    press('o');
    press('r');
    await settle();
    expect(active()).toBe('explorer.node.table.public.order_items');
    expect(byTestId('explorer.node.table.public.order_items')?.getAttribute('aria-selected')).toBe('true');
    press('ArrowLeft');
    await settle();
    expect(active()).toBe('explorer.node.group.public.table');
    press('End');
    await settle();
    expect(active()).toBe('explorer.node.more.public');
    press('Enter');
    await settle();
    press('End');
    await settle();
    expect(active()).toBe('explorer.node.type.public.product_status');
  });

  it('renders only the visible rows of a 10,000-table schema', async () => {
    app = await mountExplorer({ scenario: 'huge' });
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    await click('explorer.node.schema.bulk');
    await waitFor('explorer.node.group.bulk.table');
    expect(byTestId('explorer.node.group.bulk.table')?.textContent).toContain('10,000');
    const rendered = document.querySelectorAll('[role="treeitem"]').length;
    expect(rendered).toBeGreaterThan(10);
    expect(rendered).toBeLessThan(200);
  });
});

describe('filter box', () => {
  it('filters loaded names and highlights the matches', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    await waitFor('explorer.node.table.public.orders');
    await typeInto('explorer.filter', 'order');
    await eventually(() =>
      expect(testIds('explorer.node.table.')).toEqual([
        'explorer.node.table.public.order_items',
        'explorer.node.table.public.orders',
      ]),
    );
    expect(byTestId('explorer.node.table.public.orders')?.querySelector('mark')?.textContent).toBe('order');
    await typeInto('explorer.filter', '');
    await waitFor('explorer.node.table.public.addresses');
  });

  it('says when nothing matches the filter, and Clear filters brings the tree back', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    await waitFor('explorer.node.table.public.orders');
    await typeInto('explorer.filter', 'nothing_is_called_this');
    const empty = await waitFor('explorer.tree.noMatch');
    expect(empty.textContent).toContain('No objects match “nothing_is_called_this”.');
    (await waitFor('shared.emptyState.clearFilters')).click();
    await waitFor('explorer.node.table.public.orders');
    expect(byTestId('explorer.tree.noMatch')).toBeNull();
  });

  // #72: the filter found nothing in a schema until it had been expanded once.
  it('finds objects in schemas not loaded yet', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    await waitFor('explorer.node.table.public.orders');
    expect(byTestId('explorer.node.table.analytics.page_views')).toBeNull();
    await typeInto('explorer.filter', 'page_views');
    await waitFor('explorer.node.table.analytics.page_views');
    expect(testIds('explorer.node.table.')).toEqual(['explorer.node.table.analytics.page_views']);
  });

  it('also asks schema.search in schemas over 5,000 objects', async () => {
    app = await mountExplorer({ scenario: 'huge' });
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    await click('explorer.node.schema.bulk');
    await waitFor('explorer.node.group.bulk.table');
    // Not a substring of any name, but a fuzzy match for schema.search.
    await typeInto('explorer.filter', 't09999');
    await waitFor('explorer.node.table.bulk.table_09999');
  });
});

describe('default action from the tree', () => {
  it('opens a table with tableBrowser.open on Enter and double-click', async () => {
    const opened: unknown[] = [];
    const browser = defineFeature({
      id: 'table-browser',
      commands: [{ id: 'tableBrowser.open', title: 'fixture.hello', run: (args) => void opened.push(args) }],
    });
    app = await mountExplorer({ features: [{ feature: browser, applet: 'database' }] });
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    const orders = await waitFor('explorer.node.table.public.orders');
    orders.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await settle();
    expect(opened).toEqual([
      {
        ref: {
          connectionId: CONNECTION_IDS.prodEu,
          database: 'shop',
          schema: 'public',
          name: 'orders',
          kind: 'table',
        },
      },
    ]);
    await click('explorer.node.more.public');
    await click('explorer.node.view.public.active_products');
    press('Enter');
    await settle();
    expect(opened).toHaveLength(2);
    expect((opened[1] as { ref: ObjectRef }).ref.name).toBe('active_products');
  });
});

// WP 3.6 final review: the filter loads unloaded scopes with hits, but never one already loading, and only a few.
describe('scopesToLoad', () => {
  it('keeps unloaded scopes with hits, in hit order, skips those loading, and stops at the cap', () => {
    const hits = ['a', 'b', 'a', 'c', 'd', 'e', 'f'];
    expect(scopesToLoad(hits, new Set(['a', 'b', 'c', 'd', 'e', 'f']), new Set(['b']), 3)).toEqual([
      'a',
      'c',
      'd',
    ]);
    expect(scopesToLoad(hits, new Set(['z']), new Set(), 3)).toEqual([]);
  });
});

describe('design language rows', () => {
  it('draws the current object on surface-3 in the text colour, bold, with an accent icon', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    const row = await waitFor('explorer.node.table.public.orders');
    row.click();
    await eventually(() => expect(row.getAttribute('aria-selected')).toBe('true'));
    for (const cls of ['bg-accent', 'text-text', 'font-semibold']) expect(row.className).toContain(cls);
    const icon = (el: Element | null): string | null | undefined =>
      el?.querySelectorAll('svg')[1]?.getAttribute('class');
    expect(icon(row)).toContain('text-accent-strong');
    const other = byTestId('explorer.node.table.public.addresses');
    expect(other?.className).toContain('text-text-2');
    expect(icon(other ?? null)).not.toContain('text-accent-strong');
  });
});

describe('filter box', () => {
  // D4 final review, items 7 and 8: no command focuses the filter, so it shows no keycap and keeps no room for one;
  // it is one row tall (31 / 36 px with the density).
  it('is one row tall, with no keycap and no room kept for one', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    const filter = await waitFor('explorer.filter');
    expect(filter.className).toContain('h-[var(--suite-row-height)]');
    expect(filter.className).not.toMatch(/\bh-\[\d/);
    expect(filter.className).not.toContain('pr-12');
    expect(byTestId('explorer.panel')?.querySelector('[data-testid^="shared.shortcut."]')).toBeNull();
  });
});

describe('group rows', () => {
  it('size their count from the UI font size, as the status pill does', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    await click('explorer.node.more.public');
    const group = await waitFor('explorer.node.group.public.view');
    const count = group.querySelector('.tabular-nums');
    expect(count?.textContent).toBe('2');
    expect(count?.className).toContain('text-[calc(var(--suite-ui-font-size)*11.5/13)]');
  });
});

// UI design pass v2, board NebTable: with one schema or database, a kind's group is a "Tables · 27" heading over flat
// rows; with several schemas the tree nests as before. Either way it stays the same tree, with the same keys.
describe('the flat tree', () => {
  it('heads one database’s tables "Tables · N" and lines them up with it', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.localSqlite);
    await eventually(() =>
      expect(
        document.querySelector('[data-testid$=".table"][data-testid^="explorer.node.group."]'),
      ).not.toBeNull(),
    );
    const group = document.querySelector<HTMLElement>(
      '[data-testid^="explorer.node.group."][data-testid$=".table"]',
    )!;
    expect(group.textContent?.trim()).toMatch(/^Tables · \d+$/);
    expect(group.getAttribute('role')).toBe('treeitem');
    const table = document.querySelector<HTMLElement>('[data-testid^="explorer.node.table."]')!;
    expect(table.style.paddingLeft).toBe('8px');
  });

  it('keeps the nesting with several schemas', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    await waitFor('explorer.node.group.public.table');
    expect(byTestId('explorer.node.group.public.table')?.textContent).not.toContain('·');
  });
});
