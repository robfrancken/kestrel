import type { ObjectRef } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MenuContext } from '#app/shell/types';
import {
  byTestId,
  CONNECTION_IDS,
  compared,
  mountDiff,
  openTab,
  payloadOf,
  run,
  settle,
  watchRequests,
  type TestApp,
} from './helpers';

// The Schema diff tab (WP 5.12 Task 7.1): one tab per target, in the target's tab set, its pickers restricted to the
// target's engine family, its scopes and options saved in the tab, and its entry points.

vi.setConfig({ testTimeout: 60_000 });

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const select = async (testId: string, value: string) => {
  const element = byTestId(testId) as HTMLSelectElement;
  element.value = value;
  element.dispatchEvent(new Event('change'));
  await settle(50);
};

describe('schemaDiff.open', () => {
  it('opens one tab in the target’s tab set, and focuses it the second time', async () => {
    app = await mountDiff();
    const first = await openTab(app);
    expect(app.shell.tabs.active()).toMatchObject({
      type: 'schemaDiff',
      connectionId: CONNECTION_IDS.localSqlite,
    });
    const second = await openTab(app);
    expect(second).toBe(first);
    expect(app.shell.workspace.current().tabs.filter((t) => t.type === 'schemaDiff')).toHaveLength(1);
  });

  it('starts with the target as its own source, and the default options', async () => {
    app = await mountDiff();
    await openTab(app);
    const { source, target, options } = payloadOf(app);
    expect(target.connectionId).toBe(CONNECTION_IDS.localSqlite);
    expect(source).toEqual(target);
    expect(options.ignoreGrants).toBe(true);
  });
});

describe('the pickers', () => {
  it('offer only connections of the target’s engine family as the source', async () => {
    app = await mountDiff(CONNECTION_IDS.devMaria);
    await openTab(app);
    const options = [...(byTestId('schemaDiff.source.connection') as HTMLSelectElement).options].map(
      (o) => o.value,
    );
    expect(options.sort()).toEqual([CONNECTION_IDS.devMaria, CONNECTION_IDS.stagingShop].sort());
    expect((byTestId('schemaDiff.target.connection') as HTMLSelectElement).disabled).toBe(true);
  });

  it('open a closed source for its databases without leaving the target’s tab set', async () => {
    app = await mountDiff(CONNECTION_IDS.devMaria);
    await openTab(app);
    const opens = watchRequests(app, 'connections.open');
    await select('schemaDiff.source.connection', CONNECTION_IDS.stagingShop);
    await settle(200);
    expect(opens).toEqual([{ id: CONNECTION_IDS.stagingShop }]);
    expect(app.shell.workspace.activeConnectionId).toBe(CONNECTION_IDS.devMaria);
    expect(payloadOf(app).source.connectionId).toBe(CONNECTION_IDS.stagingShop);
    expect(byTestId('schemaDiff.source.database')).not.toBeNull();
  });

  it('show a schema picker only where the engine has schemas', async () => {
    app = await mountDiff(CONNECTION_IDS.prodEu);
    await openTab(app);
    await settle(200);
    expect(byTestId('schemaDiff.target.schema')).not.toBeNull();
    app.unmount();
    app = await mountDiff(CONNECTION_IDS.localSqlite);
    await openTab(app);
    await settle(200);
    expect(byTestId('schemaDiff.target.schema')).toBeNull();
  });

  it('swap the scopes of one connection', async () => {
    app = await mountDiff(CONNECTION_IDS.prodEu);
    await openTab(app);
    await settle(200);
    await select('schemaDiff.source.schema', 'analytics');
    const before = payloadOf(app);
    await run(app, 'schemaDiff.swap');
    await settle();
    expect(payloadOf(app).source).toEqual(before.target);
    expect(payloadOf(app).target).toEqual(before.source);
  });
});

describe('Compare', () => {
  it('sends diff.compare with the scopes and the chosen options, and keeps them in the tab', async () => {
    app = await mountDiff();
    await openTab(app);
    const sent = watchRequests(app, 'diff.compare');
    (byTestId('schemaDiff.options') as HTMLElement).click();
    await settle(50);
    (byTestId('schemaDiff.options.ignoreComments') as HTMLElement).click();
    await settle(50);
    await compared(app);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      source: { connectionId: CONNECTION_IDS.localSqlite },
      target: { connectionId: CONNECTION_IDS.localSqlite },
      options: { ignoreComments: true },
    });
    expect(payloadOf(app).options.ignoreComments).toBe(true);
    expect(byTestId('schemaDiff.summary')?.textContent).toMatch(/differences/);
    // UI-27 (board NebDiff): the counts by kind, as stat tiles.
    const tiles = ['added', 'changed', 'removed'].map((kind) => byTestId(`schemaDiff.stat.${kind}`));
    expect(tiles.every((tile) => tile !== null)).toBe(true);
    const total = tiles.reduce(
      (sum, tile) => sum + Number(tile?.querySelector('[data-slot="stat-tile-value"]')?.textContent ?? 0),
      0,
    );
    expect(byTestId('schemaDiff.summary')?.textContent).toContain(String(total));
  });

  it('lists what changes, one row each, and SQL opens the item in Details (UI-27, board NebDiff)', async () => {
    app = await mountDiff();
    await openTab(app);
    await compared(app);
    expect(byTestId('schemaDiff.view.changes')?.getAttribute('data-state')).toBe('active');
    const rows = document.querySelectorAll('[data-testid^="schemaDiff.changes.row."]');
    expect(rows.length).toBeGreaterThan(0);
    const first = rows[0]?.getAttribute('data-testid')?.replace('schemaDiff.changes.row.', '') ?? '';
    // Each row leads with a small icon for its change, not a tile (UI design pass "Icon tiles").
    expect(rows[0]?.querySelector('svg')).not.toBeNull();
    expect(rows[0]?.querySelector('[data-slot="icon-tile"]')).toBeNull();
    (byTestId(`schemaDiff.changes.sql.${first}`) as HTMLElement).click();
    await settle(50);
    expect(byTestId('schemaDiff.view.details')?.getAttribute('data-state')).toBe('active');
    expect(byTestId(`schemaDiff.tree.row.${first}`)?.getAttribute('aria-selected')).toBe('true');
  });

  it('shows the empty state before the first compare, with Compare as its action', async () => {
    app = await mountDiff();
    await openTab(app);
    expect(byTestId('shared.emptyState')).not.toBeNull();
    expect(byTestId('shared.emptyState.action')?.textContent).toMatch(/Compare/);
  });
});

describe('entry points', () => {
  const items = (
    opened: TestApp,
    menu: 'objectContext' | 'connectionContext',
    target: MenuContext['target'],
  ) => {
    const context: MenuContext = { ...opened.shell.context.view, target };
    return opened.shell.registry.menus
      .filter((m) => m.menu === menu && m.command.startsWith('schemaDiff.') && (m.when?.(context) ?? true))
      .map((m) => ({ command: m.command, args: m.args?.(context) }));
  };

  it('offers Compare with… on schema and database nodes, with that scope as the source', async () => {
    app = await mountDiff(CONNECTION_IDS.prodEu);
    const schema: ObjectRef = {
      connectionId: CONNECTION_IDS.prodEu,
      database: 'shop',
      schema: null,
      name: 'public',
      kind: 'schema',
    };
    expect(items(app, 'objectContext', { ref: schema, connectionId: CONNECTION_IDS.prodEu })).toEqual([
      {
        command: 'schemaDiff.open',
        args: { source: { connectionId: CONNECTION_IDS.prodEu, database: 'shop', schema: 'public' } },
      },
    ]);
    const table: ObjectRef = { ...schema, schema: 'public', name: 'orders', kind: 'table' };
    expect(items(app, 'objectContext', { ref: table, connectionId: CONNECTION_IDS.prodEu })).toEqual([]);
  });

  it('offers Compare schemas… on a connection, as the target', async () => {
    app = await mountDiff();
    expect(items(app, 'connectionContext', { connectionId: CONNECTION_IDS.localSqlite })).toEqual([
      {
        command: 'schemaDiff.open',
        args: { target: { connectionId: CONNECTION_IDS.localSqlite, database: null, schema: null } },
      },
    ]);
  });

  it('opens the tab pre-filled from a schema node', async () => {
    app = await mountDiff(CONNECTION_IDS.prodEu);
    await openTab(app, {
      source: { connectionId: CONNECTION_IDS.prodEu, database: 'shop', schema: 'analytics' },
    });
    expect(payloadOf(app).source).toEqual({
      connectionId: CONNECTION_IDS.prodEu,
      database: 'shop',
      schema: 'analytics',
    });
  });
});
