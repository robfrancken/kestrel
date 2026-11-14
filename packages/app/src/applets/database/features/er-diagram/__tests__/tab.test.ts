import { afterEach, describe, expect, it, vi } from 'vitest';

import { duplicateIds, renderBefore } from '#app/shell/__tests__/harness';
import type { CommandDefinition } from '#app/shell/types';
import ErDiagramTab from '../components/ErDiagramTab.vue';
import { tableKey } from '../model/model';
import { useErDiagramStore } from '../stores/diagram';
import { byTestId, mountDiagram, ref, run, settle, waitFor, type TestApp } from './helpers';
import { inert, reasonOf } from '#app/shell/__tests__/tooltip';

// The tab on the mock core (WP 5.8 plan §2.5, §2.7, §2.10): the canvas draws what is in view, less of it zoomed out,
// server text as text; the keyboard moves between tables, follows keys, moves a table and opens it; the list and the
// details reach every table; and the empty, too-many and picker states.

vi.setConfig({ testTimeout: 60_000 });

const HOSTILE = '</text><script>x</script>';
let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Stub commands that record what they were given. */
function recording(...ids: string[]): { stubs: CommandDefinition<unknown>[]; calls: [string, unknown][] } {
  const calls: [string, unknown][] = [];
  const stubs = ids.map((id) => ({ id, title: id, run: (args: unknown) => void calls.push([id, args]) }));
  return { stubs, calls };
}

async function opened(stubs: CommandDefinition<unknown>[] = [], schema = 'app') {
  app = await mountDiagram({ stubs });
  await run(app, 'erDiagram.open', { ref: ref.schema(schema) });
  await waitFor('erDiagram.root', 5000);
  const tab = app.shell.tabs.active();
  const session = useErDiagramStore().get(tab?.id ?? '');
  if (!session) throw new Error('no session');
  for (let i = 0; i < 100 && session.status.value !== 'ready'; i++) await settle(20);
  await settle(50);
  return { app, session };
}

const canvas = () => byTestId('erDiagram.canvas') as unknown as SVGSVGElement;
const nodes = () =>
  [...document.querySelectorAll('[data-testid^="erDiagram.node."]')].filter(
    (n) => n.getAttribute('data-testid') !== 'erDiagram.node.column',
  );
const node = (name: string) =>
  nodes().find((n) => n.getAttribute('data-testid') === `erDiagram.node.${name}`);
const key = (name: string, schema = 'app') => tableKey({ database: 'shop', schema, name });
const press = async (target: Element, init: KeyboardEventInit) => {
  target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  await settle(20);
};

describe('the canvas', () => {
  it('draws the laid-out diagram in the tab, fitted, and says which runner laid it out', async () => {
    const { session } = await opened();
    expect(byTestId('erDiagram.root')?.dataset.status).toBe('ready');
    expect(canvas().getAttribute('data-layout-runner')).toBe('inline');
    expect(canvas().getAttribute('role')).toBe('application');
    expect(session.zoom.value).toBeLessThan(0.5);
    // UI-27 (board NebER): the canvas in a card, and no header tile: a tool page isn't an object (UI design pass).
    expect(byTestId('erDiagram.toolbar')?.querySelector('[data-slot="icon-tile"]')).toBeNull();
    expect(canvas().closest('[data-slot="card"]')).not.toBeNull();
  });

  it('draws only the tables in view at 100 %, and less of each when zoomed out', async () => {
    const { session } = await opened();
    // Fitted: 300 tables are boxes without text.
    expect(canvas().querySelectorAll('[data-testid^="erDiagram.node."] text')).toHaveLength(0);
    await run(app as TestApp, 'erDiagram.actualSize');
    await settle(20);
    expect(session.zoom.value).toBeCloseTo(1);
    expect(nodes().length).toBeGreaterThan(0);
    expect(nodes().length).toBeLessThan(60);
    expect(canvas().querySelectorAll('[data-testid="erDiagram.node.column"]').length).toBeGreaterThan(0);
    session.view?.zoomBy(0.4);
    await settle(20);
    expect(canvas().querySelectorAll('[data-testid="erDiagram.node.column"]')).toHaveLength(0);
    expect(canvas().querySelectorAll('[data-testid^="erDiagram.node."] text').length).toBeGreaterThan(0);
  });

  it('keeps the focused table drawn when the view moves away from it', async () => {
    const { session } = await opened();
    await run(app as TestApp, 'erDiagram.actualSize');
    session.view?.reveal(key('tree_nodes'));
    await settle(20);
    for (let i = 0; i < 20; i++)
      canvas().dispatchEvent(
        new WheelEvent('wheel', { deltaX: 5000, deltaY: 5000, bubbles: true, cancelable: true }),
      );
    await settle(20);
    expect(node('tree_nodes')).toBeDefined();
    expect(canvas().getAttribute('aria-activedescendant')).toBe(node('tree_nodes')?.id);
  });

  it('shows a hostile table name as text, with its controls as escapes, and runs nothing', async () => {
    const { session } = await opened();
    await run(app as TestApp, 'erDiagram.actualSize');
    session.view?.reveal(key(HOSTILE));
    await settle(30);
    const hostile = node(HOSTILE);
    expect(hostile).toBeDefined();
    expect(hostile?.querySelector('script')).toBeNull();
    expect(document.querySelector('script[data-testid], svg script')).toBeNull();
    expect(hostile?.querySelector('title')?.textContent).toBe(HOSTILE);
    // The node clips the name; the escape is there, and the details show it whole.
    expect(hostile?.textContent).toContain('note\\u{');
    expect(byTestId('erDiagram.details.columns')?.textContent).toContain('note\\u{202E}evil');
    expect(byTestId('erDiagram.details.comment')?.textContent).toContain('\\u{202E}txt');
    expect(byTestId('erDiagram.details.comment')?.textContent).toContain('%%{init');
  });

  it('marks key columns with words, not colour alone', async () => {
    const { session } = await opened();
    await run(app as TestApp, 'erDiagram.actualSize');
    session.view?.reveal(key('sales_order_lines'));
    await settle(30);
    const rows = [
      ...(node('sales_order_lines')?.querySelectorAll('[data-testid="erDiagram.node.column"]') ?? []),
    ];
    expect(rows.map((r) => r.querySelector('text')?.textContent)).toEqual(['PK', 'PK', '']);
    // UI-27 (board NebER): the marker's word keeps a colour, and the focused table's header is filled.
    expect(rows[0]?.querySelector('text')?.getAttribute('class')).toContain('fill-warning');
    session.focus(key('sales_order_lines'));
    await settle(30);
    expect(
      node('sales_order_lines')?.querySelector('[data-testid="erDiagram.node.focusHeader"]'),
    ).not.toBeNull();
  });
});

describe('the keyboard', () => {
  it('moves between tables with the arrows, and opens one with Enter and Shift+Enter', async () => {
    const { stubs, calls } = recording('tableBrowser.open', 'structure.open');
    const { session } = await opened(stubs);
    await press(canvas(), { key: 'Home' });
    const first = session.focused.value;
    expect(first).toBe(session.model.value?.tables[0]?.key);
    await press(canvas(), { key: 'ArrowRight' });
    expect(session.focused.value).not.toBe(first);
    expect(canvas().getAttribute('aria-activedescendant')).toBeTruthy();
    await press(canvas(), { key: 'Enter' });
    await press(canvas(), { key: 'Enter', shiftKey: true });
    const focusedRef = session.model.value?.tables.find((t) => t.key === session.focused.value)?.ref;
    expect(calls).toEqual([
      ['tableBrowser.open', { ref: focusedRef }],
      ['structure.open', { ref: focusedRef }],
    ]);
  });

  it('moves the focused table 16 px with Shift+arrow, and 64 px with the modifier too', async () => {
    const { session } = await opened();
    session.view?.reveal(key('tree_nodes'));
    const before = session.layout.value?.boxes.get(key('tree_nodes'));
    await press(canvas(), { key: 'ArrowRight', shiftKey: true });
    await press(canvas(), { key: 'ArrowDown', shiftKey: true, ctrlKey: true });
    expect(session.layout.value?.boxes.get(key('tree_nodes'))).toMatchObject({
      x: (before?.x ?? 0) + 16,
      y: (before?.y ?? 0) + 64,
    });
    expect(byTestId('erDiagram.announce')?.textContent).toContain('tree_nodes');
  });

  it('follows the focused table’s keys with Alt+→, saying where it went', async () => {
    const { session } = await opened();
    session.view?.reveal(key('sales_shipment_lines'));
    await press(canvas(), { key: 'ArrowRight', altKey: true });
    expect(session.focused.value).toBe(key('sales_order_lines'));
    expect(byTestId('erDiagram.announce')?.textContent).toBe(
      'sales_shipment_lines references sales_order_lines (order_id → order_id, line_no → line_no)',
    );
  });

  it('shows the focused table’s related tables with R, and goes back with Escape', async () => {
    const { session } = await opened();
    session.view?.reveal(key('tree_nodes'));
    await press(canvas(), { key: 'r' });
    for (let i = 0; i < 50 && session.status.value !== 'ready'; i++) await settle(20);
    expect(session.payload.value).toMatchObject({ mode: 'related', start: 'tree_nodes' });
    await press(canvas(), { key: 'Escape' });
    for (let i = 0; i < 50 && session.status.value !== 'ready'; i++) await settle(20);
    expect(session.payload.value.mode).toBe('schema');
  });
});

describe('the list and the details', () => {
  it('filters the tables as you type, and Enter at once focuses the table on the canvas', async () => {
    const { session } = await opened();
    const search = byTestId('erDiagram.list.search') as HTMLInputElement;
    search.value = 'shipment';
    search.dispatchEvent(new Event('input'));
    await settle(0);
    const items = [...document.querySelectorAll('[data-testid^="erDiagram.list.item."]')];
    expect(items.map((i) => i.getAttribute('data-testid'))).toEqual([
      'erDiagram.list.item.sales_shipment_lines',
    ]);
    await press(search, { key: 'Enter' });
    expect(session.focused.value).toBe(key('sales_shipment_lines'));
  });

  it('lists the focused table’s columns and keys, each key a way to the other table', async () => {
    const { stubs, calls } = recording('tableBrowser.open');
    const { session } = await opened(stubs);
    session.view?.reveal(key('sales_orders'));
    await settle(30);
    expect(byTestId('erDiagram.details.name')?.textContent).toBe('sales_orders');
    expect(byTestId('erDiagram.details.columns')?.textContent).toContain('referrer_id');
    (byTestId('erDiagram.details.relation.sales_orders_customer_fk') as HTMLElement).click();
    await settle(20);
    expect(session.focused.value).toBe(key('acct_users'));
    (byTestId('erDiagram.details.open') as HTMLElement).click();
    await settle(20);
    expect(calls).toEqual([
      ['tableBrowser.open', { ref: expect.objectContaining({ name: 'acct_users' }) as unknown }],
    ]);
  });
});

describe('the states', () => {
  it('says a schema has no tables, with Create table for that scope', async () => {
    const { stubs, calls } = recording('structure.createTable');
    await opened(stubs, 'scratch');
    await waitFor('erDiagram.empty');
    // The toolbar says why its buttons are disabled.
    expect(reasonOf('erDiagram.toolbar.relayout')).toBe('This schema has no tables to draw');
    (byTestId('erDiagram.empty.create') as HTMLElement).click();
    await settle(20);
    expect(calls).toEqual([['structure.createTable', { database: 'shop', schema: 'scratch' }]]);
  });

  it('opens a schema past the cap on the picker, whose table shows its related tables', async () => {
    app = await mountDiagram({ scenario: 'huge' });
    await run(app, 'erDiagram.open', { ref: ref.schema('bulk') });
    await waitFor('erDiagram.picker');
    expect(byTestId('erDiagram.picker')?.textContent).toContain('10,000');
    const reason = (): string | null => reasonOf('erDiagram.toolbar.zoomIn');
    expect(reason()).toBe('Pick a table to draw first');
    expect(inert('erDiagram.toolbar.zoomIn')).toBe(true);
    const search = byTestId('erDiagram.picker.search') as HTMLInputElement;
    search.value = 'table_00042';
    search.dispatchEvent(new Event('input'));
    const item = await waitFor('erDiagram.picker.item.table_00042');
    item.click();
    await waitFor('erDiagram.canvas');
    const session = useErDiagramStore().get(app.shell.tabs.active()?.id ?? '');
    expect(session?.payload.value).toMatchObject({ mode: 'related', start: 'table_00042' });
    for (let i = 0; i < 100 && session?.status.value !== 'ready'; i++) await settle(20);
    await settle(20);
    expect(reason()).toBeNull();
    expect(inert('erDiagram.toolbar.zoomIn')).toBe(false);
  });
});

// WP 5.14 (plan §2.4): two diagram tabs on screen at once, as split panes show them.
describe('two diagram tabs on screen', () => {
  it("Find focuses the active tab's search, not the first in the document", async () => {
    const { app: mounted } = await opened();
    const first = mounted.shell.tabs.active();
    await run(mounted, 'erDiagram.open', { ref: ref.schema('audit') });
    const second = useErDiagramStore().get(mounted.shell.tabs.active()?.id ?? '');
    for (let i = 0; i < 100 && second?.status.value !== 'ready'; i++) await settle(20);
    // The first tab's copy comes first in the document.
    const off = renderBefore(mounted, ErDiagramTab, { tab: first });
    await settle(100);
    expect(document.querySelectorAll('[data-testid="erDiagram.list.search"]')).toHaveLength(2);
    expect(duplicateIds()).toEqual([]);
    await run(mounted, 'erDiagram.find');
    expect(document.activeElement?.getAttribute('data-testid')).toBe('erDiagram.list.search');
    expect(mounted.el.contains(document.activeElement)).toBe(true);
    off();
  });
});
