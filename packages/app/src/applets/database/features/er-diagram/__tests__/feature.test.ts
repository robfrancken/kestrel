import type { ObjectRef } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MenuContext } from '#app/shell/types';
import { ER_DIAGRAM_TAB, type ErDiagramPayload } from '../types';
import { CONNECTION_IDS, mountDiagram, ref, run, waitFor, type TestApp } from './helpers';

// The ER diagram's entry points (WP 5.8 plan §2.6): "Show diagram" on schema nodes, and on database nodes of an engine
// without schemas; "Show related tables" on table nodes; the palette. One tab per scope, in the connection's tab set.

vi.setConfig({ testTimeout: 60_000 });

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function items(opened: TestApp, target: MenuContext['target']) {
  const context: MenuContext = { ...opened.shell.context.view, target };
  return opened.shell.registry.menus
    .filter(
      (m) => m.menu === 'objectContext' && m.command.startsWith('erDiagram.') && (m.when?.(context) ?? true),
    )
    .map((m) => ({ title: m.title, args: m.args?.(context) }));
}

const diagrams = (opened: TestApp) =>
  opened.shell.workspace.current().tabs.filter((t) => t.type === ER_DIAGRAM_TAB);
const payload = (opened: TestApp) => opened.shell.tabs.active()?.payload as ErDiagramPayload;

describe('the menus', () => {
  it('offers Show diagram on a schema node, and Show related tables on a table node', async () => {
    app = await mountDiagram();
    const schema = ref.schema('app');
    expect(items(app, { ref: schema, connectionId: CONNECTION_IDS.prodEu })).toEqual([
      { title: 'erDiagram.menu.showDiagram', args: { ref: schema } },
    ]);
    const table = ref.table('sales_orders');
    expect(items(app, { ref: table, connectionId: CONNECTION_IDS.prodEu })).toEqual([
      { title: 'erDiagram.menu.showRelated', args: { ref: table } },
    ]);
  });

  it('offers Show diagram on a database node only where the engine has no schemas', async () => {
    app = await mountDiagram();
    const shop: ObjectRef = {
      connectionId: CONNECTION_IDS.prodEu,
      database: null,
      schema: null,
      name: 'shop',
      kind: 'database',
    };
    expect(items(app, { ref: shop, connectionId: CONNECTION_IDS.prodEu })).toEqual([]);
    app.unmount();
    app = await mountDiagram({ connectionId: CONNECTION_IDS.localSqlite, scenario: 'default' });
    const main: ObjectRef = {
      connectionId: CONNECTION_IDS.localSqlite,
      database: null,
      schema: null,
      name: 'main',
      kind: 'database',
    };
    expect(items(app, { ref: main, connectionId: CONNECTION_IDS.localSqlite })).toHaveLength(1);
  });
});

describe('erDiagram.open', () => {
  it('opens one tab per scope, and focuses it the second time', async () => {
    app = await mountDiagram();
    const first = await run(app, 'erDiagram.open', { ref: ref.schema('app') });
    await waitFor('erDiagram.root');
    const second = await run(app, 'erDiagram.open', { ref: ref.schema('app') });
    expect(second).toBe(first);
    expect(diagrams(app)).toHaveLength(1);
    expect(app.shell.tabs.active()).toMatchObject({
      type: ER_DIAGRAM_TAB,
      connectionId: CONNECTION_IDS.prodEu,
    });
    expect(payload(app)).toMatchObject({
      database: 'shop',
      schema: 'app',
      mode: 'schema',
      start: null,
      depth: 1,
    });
    await run(app, 'erDiagram.open', { ref: ref.schema('audit') });
    expect(diagrams(app)).toHaveLength(2);
  });

  it('opens a table’s related tables in its scope’s tab, at the depth asked for', async () => {
    app = await mountDiagram();
    await run(app, 'erDiagram.open', { ref: ref.table('tree_nodes'), depth: 2 });
    expect(payload(app)).toMatchObject({ schema: 'app', mode: 'related', start: 'tree_nodes', depth: 2 });
    await run(app, 'erDiagram.open', { ref: ref.schema('app') });
    expect(diagrams(app)).toHaveLength(1);
    expect(payload(app)).toMatchObject({ mode: 'schema', start: null });
  });

  it('opens the connection’s current scope from the palette', async () => {
    app = await mountDiagram();
    await run(app, 'erDiagram.open');
    expect(payload(app)).toMatchObject({ database: 'shop', schema: 'public' });
    expect(app.shell.tabs.active()?.title).toBe('public diagram');
  });

  it('binds Mod+F to the tab’s find without a conflict', async () => {
    app = await mountDiagram();
    const conflicts = app.shell.keymap.value.conflicts();
    expect(conflicts.filter((c) => c.commandIds.some((id) => id.startsWith('erDiagram.')))).toEqual([]);
  });
});
