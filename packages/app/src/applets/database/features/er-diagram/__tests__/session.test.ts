import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSession, type DiagramSession } from '../composables/session';
import { layoutKey } from '../composables/positions';
import { tableKey } from '../model/model';
import type { ErDiagramPayload } from '../types';
import { CONNECTION_IDS, inlineLayout, mountDiagram, settle, type TestApp } from './helpers';

// One tab's diagram (WP 5.8 plan §2.2, §2.6): count the scope's tables, read them with schema.tables (or walk a table's
// keys with schema.table), build the model, lay it out, put back the tables the user moved, and keep the moves.

const scope = (schema: string, overrides: Partial<ErDiagramPayload> = {}): ErDiagramPayload => ({
  database: 'shop',
  schema,
  mode: 'schema',
  start: null,
  depth: 1,
  compact: false,
  ...overrides,
});

let session: DiagramSession | null = null;
afterEach(() => {
  vi.useRealTimers();
  session?.dispose();
  session = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function open(app: TestApp, payload: ErDiagramPayload): DiagramSession {
  const tab = { id: 'tab-1', connectionId: CONNECTION_IDS.prodEu, payload };
  session = createSession(app.shell.featureContext, tab, { layout: inlineLayout });
  return session;
}

/** Every request the window sends for `method`. */
function requests(app: TestApp, method: string): unknown[] {
  const seen: unknown[] = [];
  const transport = app.transport();
  const send = transport.send.bind(transport);
  transport.send = (message) => {
    if (message.t === 'req' && message.method === method) seen.push(message.params);
    send(message);
  };
  return seen;
}

const key = (name: string, schema = 'app') => tableKey({ database: 'shop', schema, name });

describe('the diagram session', () => {
  it('reads a whole schema with one schema.tables, lays it out and is ready', async () => {
    const app = await mountDiagram();
    const tables = requests(app, 'schema.tables');
    const s = open(app, scope('app'));
    await s.load();
    expect(s.status.value).toBe('ready');
    expect(s.count.value).toBe(300);
    expect(tables).toHaveLength(1);
    expect(s.model.value?.tables.filter((t) => !t.stub)).toHaveLength(300);
    expect(s.layout.value?.boxes.size).toBe(s.model.value?.tables.length);
    expect(s.layout.value?.runner).toBe('inline');
    // The key into schema audit is a stub, never read.
    expect(s.model.value?.tables.find((t) => t.key === key('actors', 'audit'))?.stub).toBe(true);
  });

  it('is empty for a schema without tables, and opens the picker past the cap without reading the tables', async () => {
    const app = await mountDiagram();
    const tables = requests(app, 'schema.tables');
    const empty = open(app, scope('scratch'));
    await empty.load();
    expect(empty.status.value).toBe('empty');
    empty.dispose();
    const huge = await mountDiagram({ scenario: 'huge' });
    const hugeTables = requests(huge, 'schema.tables');
    const big = open(huge, scope('bulk'));
    await big.load();
    expect(big.status.value).toBe('tooMany');
    expect(big.count.value).toBe(10_000);
    expect(tables).toHaveLength(0);
    expect(hugeTables).toHaveLength(0);
  });

  it('in related mode reads only the tables it shows, through schema.table', async () => {
    const app = await mountDiagram();
    const tables = requests(app, 'schema.tables');
    const single = requests(app, 'schema.table');
    const s = open(app, scope('app', { mode: 'related', start: 'sales_orders', depth: 1 }));
    await s.load();
    expect(s.status.value).toBe('ready');
    expect(tables).toHaveLength(0);
    const names = s.model.value?.tables
      .filter((t) => !t.stub)
      .map((t) => t.ref.name)
      .sort();
    // audit.actors is one key away too, so it was read: it isn't a stub here.
    expect(names).toEqual(['acct_users', 'actors', 'sales_order_lines', 'sales_orders']);
    expect(s.model.value?.tables.find((t) => t.key === key('actors', 'audit'))?.stub).toBe(false);
    expect(single.length).toBeGreaterThanOrEqual(4);
  });

  it('switches between related and whole-schema mode, keeping the payload in the tab', async () => {
    const app = await mountDiagram();
    const update = vi.spyOn(app.shell.featureContext.tabs, 'update');
    const s = open(app, scope('app'));
    await s.load();
    await s.showRelated('tree_nodes', 2);
    expect(s.payload.value).toMatchObject({ mode: 'related', start: 'tree_nodes', depth: 2 });
    expect(update).toHaveBeenLastCalledWith('tab-1', {
      payload: expect.objectContaining({ mode: 'related' }) as unknown,
    });
    expect(s.model.value?.tables.map((t) => t.ref.name)).toEqual(['tree_nodes']);
    await s.showSchema();
    expect(s.payload.value).toMatchObject({ mode: 'schema', start: null });
    expect(s.model.value?.tables.length).toBeGreaterThan(300);
  });

  it('saves a moved table 500 ms later, and puts it back when the tab loads again', async () => {
    const app = await mountDiagram();
    const s = open(app, scope('app'));
    await s.load();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    s.move(key('tree_nodes'), 1234, 5678);
    expect(s.layout.value?.boxes.get(key('tree_nodes'))).toMatchObject({ x: 1234, y: 5678 });
    const set = requests(app, 'uiState.set');
    await vi.advanceTimersByTimeAsync(499);
    expect(set).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(set).toEqual([
      {
        key: layoutKey(CONNECTION_IDS.prodEu, 'shop', 'app'),
        value: { version: 1, positions: { [key('tree_nodes')]: [1234, 5678] } },
      },
    ]);
    vi.useRealTimers();
    await settle(20);
    s.dispose();
    const again = open(app, scope('app'));
    await again.load();
    expect(again.layout.value?.boxes.get(key('tree_nodes'))).toMatchObject({ x: 1234, y: 5678 });
  });

  it('saves nothing for a move in related mode', async () => {
    const app = await mountDiagram();
    const set = requests(app, 'uiState.set');
    const s = open(app, scope('app', { mode: 'related', start: 'tree_nodes' }));
    await s.load();
    s.move(key('tree_nodes'), 10, 10);
    s.dispose();
    await settle(600);
    expect(set).toEqual([]);
  });

  it('re-lays out without the saved positions, and Undo puts them back', async () => {
    const app = await mountDiagram();
    const shown: { title: string; action?: { run(): void } }[] = [];
    vi.spyOn(app.shell.featureContext.toasts, 'show').mockImplementation((t) => void shown.push(t));
    const s = open(app, scope('app'));
    await s.load();
    const placed = s.layout.value?.boxes.get(key('tree_nodes'));
    s.move(key('tree_nodes'), 9999, 9999);
    await s.relayout();
    expect(s.layout.value?.boxes.get(key('tree_nodes'))).toMatchObject({ x: placed?.x, y: placed?.y });
    shown.at(-1)?.action?.run();
    expect(s.layout.value?.boxes.get(key('tree_nodes'))).toMatchObject({ x: 9999, y: 9999 });
  });

  it('keeps every table where it is in compact mode, smaller', async () => {
    const app = await mountDiagram();
    const s = open(app, scope('app'));
    await s.load();
    const before = s.layout.value?.boxes.get(key('sales_orders'));
    s.setCompact(true);
    const after = s.layout.value?.boxes.get(key('sales_orders'));
    expect(after).toMatchObject({ x: before?.x, y: before?.y });
    expect(after?.height).toBeLessThan(before?.height ?? 0);
    expect(s.payload.value.compact).toBe(true);
  });

  it('says when the schema changed, and doesn’t reload by itself', async () => {
    const app = await mountDiagram();
    const s = open(app, scope('app'));
    await s.load();
    const tables = requests(app, 'schema.tables');
    await app.shell.featureContext.core.schema.refresh({
      connectionId: CONNECTION_IDS.prodEu,
      database: 'shop',
      schema: 'app',
    });
    await settle(50);
    expect(s.changed.value).toBe(true);
    expect(tables).toHaveLength(0);
  });

  it('cancels a load when asked or disposed, and is cancelled', async () => {
    const app = await mountDiagram({ scenario: 'erDiagram' });
    const s = open(app, scope('app'));
    const loading = s.load();
    s.cancel();
    await loading;
    expect(s.status.value).toBe('cancelled');
    expect(s.model.value).toBeNull();
  });

  it('shows a failure with the core’s message', async () => {
    const app = await mountDiagram();
    const s = open(app, scope('no_such_schema'));
    await s.load();
    expect(s.status.value).toBe('failed');
    expect(s.error.value?.message).toMatch(/no_such_schema/);
  });
});
