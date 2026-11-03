import { suiteError } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { primaryButtons } from '#app/shared/components/__tests__/buttons';
import { memoryStorage } from '#app/shell/__tests__/harness';
import { defineFeature } from '#app/shell/types';
import { useConnectionsUiStore } from '../stores/ui';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  GROUP_IDS,
  key,
  mountConnections,
  pickMenu,
  settle,
  type,
  visibleRows,
  waitFor,
  watchCalls,
  type TestApp,
} from './helpers';

// WP 1.11 scope item 1: the welcome view (tree, collapse, search, recents, drag and drop, actions, contributions).

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const { prodEu, stagingShop, devMaria, localSqlite } = CONNECTION_IDS;

const drag = async (
  fromId: string,
  toId: string,
  position: 'before' | 'inside' = 'inside',
): Promise<void> => {
  const from = await waitFor(`connections.tree.row.${fromId}`);
  const to = await waitFor(`connections.tree.row.${toId}`);
  from.dispatchEvent(new Event('dragstart', { bubbles: true }));
  const over = new Event('dragover', { bubbles: true, cancelable: true });
  Object.assign(over, { offsetY: position === 'before' ? 0 : 12 });
  to.dispatchEvent(over);
  const drop = new Event('drop', { bubbles: true, cancelable: true });
  Object.assign(drop, { offsetY: position === 'before' ? 0 : 12 });
  to.dispatchEvent(drop);
  from.dispatchEvent(new Event('dragend', { bubbles: true }));
  await settle();
};

describe('the tree', () => {
  it('lists saved connections in their groups with engine, environment, where and last used', async () => {
    app = await mountConnections();
    expect(visibleRows()).toEqual([
      GROUP_IDS.shop,
      prodEu,
      stagingShop,
      GROUP_IDS.local,
      devMaria,
      localSqlite,
    ]);
    const row = byTestId(`connections.tree.row.${prodEu}`);
    expect(row?.getAttribute('role')).toBe('treeitem');
    expect(row?.getAttribute('aria-level')).toBe('2');
    expect(row?.querySelector('[data-testid="connections.tree.engine"]')?.textContent).toBe('PG');
    expect(row?.textContent).toContain('prod-eu');
    expect(row?.textContent).toContain('Production');
    expect(row?.querySelector('[data-testid="connections.tree.target"]')?.textContent).toBe(
      'shop_ro@db-eu-private.internal:5432 via bastion-eu',
    );
    expect(row?.querySelector('[data-testid="connections.tree.lastUsed"]')?.textContent).not.toBe('');
    expect(
      byTestId(`connections.tree.row.${localSqlite}`)?.querySelector(
        '[data-testid="connections.tree.target"]',
      )?.textContent,
    ).toBe('~/Projects/shop/local.sqlite');
  });

  it('nests groups inside groups', async () => {
    app = await mountConnections();
    const core = app.shell.core.client;
    const sub = await core.groups.save({
      group: { name: 'EU', parentId: GROUP_IDS.shop, order: 0, collapsed: false },
    });
    await core.connections.move({ items: [{ id: prodEu, groupId: sub.id, order: 0 }] });
    await app.shell.connections.refresh(core);
    await settle();
    expect(visibleRows()).toEqual([
      GROUP_IDS.shop,
      sub.id,
      prodEu,
      stagingShop,
      GROUP_IDS.local,
      devMaria,
      localSqlite,
    ]);
    expect(byTestId(`connections.tree.row.${prodEu}`)?.getAttribute('aria-level')).toBe('3');
  });

  it('collapses groups and remembers it through uiState', async () => {
    const storage = memoryStorage();
    app = await mountConnections({ storage });
    await click(`connections.tree.toggle.${GROUP_IDS.shop}`);
    expect(visibleRows()).toEqual([GROUP_IDS.shop, GROUP_IDS.local, devMaria, localSqlite]);
    expect(byTestId(`connections.tree.row.${GROUP_IDS.shop}`)?.getAttribute('aria-expanded')).toBe('false');
    expect(app.mock.state.uiState.get('connections.tree.collapsed')).toEqual([GROUP_IDS.shop]);
    app.unmount();
    app = await mountConnections({ storage });
    expect(visibleRows()).toEqual([GROUP_IDS.shop, GROUP_IDS.local, devMaria, localSqlite]);
  });

  it('filters by name, host or database', async () => {
    app = await mountConnections();
    const search = await waitFor('connections.welcome.search');
    await type(search, 'staging-db');
    expect(visibleRows()).toEqual([GROUP_IDS.shop, stagingShop]);
    await type(search, 'SHOP_DEV');
    expect(visibleRows()).toEqual([GROUP_IDS.local, devMaria]);
    await type(search, 'local.sql');
    expect(visibleRows()).toEqual([GROUP_IDS.local, localSqlite]);
    await type(search, 'nothing-like-this');
    expect(visibleRows()).toEqual([]);
    expect(byTestId('connections.tree.noMatches')).not.toBeNull();
    // Filtered out, not nothing yet: the first run stays away, and Clear filters brings the connections back.
    expect(byTestId('connections.firstRun')).toBeNull();
    expect(byTestId('connections.tree.noMatches')?.textContent).toContain(
      'No connections match the search or the environment filter.',
    );
    await click('connections.tree.noMatches.clear');
    expect((search as HTMLInputElement).value).toBe('');
    expect(visibleRows()).toEqual([
      GROUP_IDS.shop,
      prodEu,
      stagingShop,
      GROUP_IDS.local,
      devMaria,
      localSqlite,
    ]);
  });

  it('has a search box whose height follows the density', async () => {
    app = await mountConnections();
    const search = await waitFor('connections.welcome.search');
    expect(search.className).toContain('h-[calc(var(--suite-row-height)+7px)]');
    expect(search.className).not.toMatch(/\bh-\[\d/);
  });

  it('shows recently used connections as cards', async () => {
    app = await mountConnections();
    const strip = await waitFor('connections.recent');
    expect(strip.querySelector(`[data-testid="connections.recent.${prodEu}"]`)).not.toBeNull();
    expect(strip.querySelector(`[data-testid="connections.recent.${localSqlite}"]`)).toBeNull();
  });
});

describe('drag and drop', () => {
  it('moves a connection into another group', async () => {
    app = await mountConnections();
    await drag(localSqlite, GROUP_IDS.shop);
    expect(app.mock.state.connections.get(localSqlite)?.groupId).toBe(GROUP_IDS.shop);
    expect(visibleRows()).toEqual([
      GROUP_IDS.shop,
      prodEu,
      stagingShop,
      localSqlite,
      GROUP_IDS.local,
      devMaria,
    ]);
  });

  it('reorders connections inside a group, in one atomic move', async () => {
    app = await mountConnections();
    const calls = watchCalls(app);
    await drag(stagingShop, prodEu, 'before');
    expect(calls.filter((m) => m === 'connections.move')).toHaveLength(1);
    expect(visibleRows().slice(0, 3)).toEqual([GROUP_IDS.shop, stagingShop, prodEu]);
    expect(app.mock.state.connections.get(stagingShop)?.order).toBeLessThan(
      app.mock.state.connections.get(prodEu)?.order ?? -1,
    );
  });

  it('moves a group into another group', async () => {
    app = await mountConnections();
    await drag(GROUP_IDS.local, GROUP_IDS.shop);
    expect(app.mock.state.groups.get(GROUP_IDS.local)?.parentId).toBe(GROUP_IDS.shop);
    expect(byTestId(`connections.tree.row.${devMaria}`)?.getAttribute('aria-level')).toBe('3');
  });

  it('never moves a group into itself', async () => {
    app = await mountConnections();
    const calls = watchCalls(app);
    await drag(GROUP_IDS.shop, GROUP_IDS.shop);
    expect(calls).not.toContain('groups.reorder');
  });

  it('puts everything back when the move fails', async () => {
    app = await mountConnections();
    watchCalls(app, ['connections.move']);
    await drag(localSqlite, GROUP_IDS.shop);
    expect(visibleRows()).toEqual([
      GROUP_IDS.shop,
      prodEu,
      stagingShop,
      GROUP_IDS.local,
      devMaria,
      localSqlite,
    ]);
    expect(app.mock.state.connections.get(localSqlite)?.groupId).toBe(GROUP_IDS.local);
    expect(document.body.textContent).toContain("Couldn't move");
  });
});

describe('actions', () => {
  it('connects with Enter or a double-click', async () => {
    app = await mountConnections();
    key(await waitFor(`connections.tree.row.${localSqlite}`), 'Enter');
    await settle(50);
    expect(app.shell.workspace.activeConnectionId).toBe(localSqlite);
    app.shell.workspace.setActiveConnection(null);
    await settle();
    (await waitFor(`connections.tree.row.${localSqlite}`)).dispatchEvent(
      new MouseEvent('dblclick', { bubbles: true }),
    );
    await settle(50);
    expect(app.shell.workspace.activeConnectionId).toBe(localSqlite);
  });

  it('opens the form for a new connection, and for editing', async () => {
    app = await mountConnections();
    const ui = useConnectionsUiStore();
    await click('connections.welcome.new');
    expect(ui.form).toMatchObject({ connectionId: null });
    ui.closeForm();
    await pickMenu(`connections.tree.menu.${prodEu}`, 'connections.tree.menuItem.connections.edit');
    expect(ui.form).toMatchObject({ connectionId: prodEu });
  });

  it('creates and renames groups', async () => {
    app = await mountConnections();
    await click('connections.welcome.newGroup');
    await type(await waitFor('shell.dialog.input'), 'Analytics');
    await click('shell.dialog.confirm');
    const created = [...app.mock.state.groups.values()].find((g) => g.name === 'Analytics');
    expect(created).toBeDefined();
    expect(visibleRows()).toContain(created?.id);

    await pickMenu(`connections.tree.menu.${GROUP_IDS.local}`, 'connections.tree.menuItem.rename');
    await type(await waitFor('shell.dialog.input'), 'On my machine');
    await click('shell.dialog.confirm');
    expect(app.mock.state.groups.get(GROUP_IDS.local)?.name).toBe('On my machine');
    expect(byTestId(`connections.tree.row.${GROUP_IDS.local}`)?.textContent).toContain('On my machine');
  });

  it('duplicates a connection', async () => {
    app = await mountConnections();
    await pickMenu(`connections.tree.menu.${prodEu}`, 'connections.tree.menuItem.duplicate');
    const copy = [...app.mock.state.connections.values()].find((c) => c.name === 'prod-eu copy');
    expect(copy).toBeDefined();
    expect(visibleRows()).toContain(copy?.id);
  });

  it('deletes a connection after confirmation', async () => {
    app = await mountConnections();
    await pickMenu(`connections.tree.menu.${devMaria}`, 'connections.tree.menuItem.delete');
    expect((await waitFor('shell.dialog')).textContent).toContain('dev-maria');
    await click('shell.dialog.cancel');
    expect(app.mock.state.connections.has(devMaria)).toBe(true);
    await pickMenu(`connections.tree.menu.${devMaria}`, 'connections.tree.menuItem.delete');
    await click('shell.dialog.confirm');
    expect(app.mock.state.connections.has(devMaria)).toBe(false);
    expect(visibleRows()).not.toContain(devMaria);
  });

  it('opens a connection in a new window', async () => {
    app = await mountConnections();
    const newWindow = vi.spyOn(app.shell.platform, 'newWindow').mockImplementation(() => undefined);
    await pickMenu(
      `connections.tree.menu.${prodEu}`,
      'connections.tree.menuItem.connections.openInNewWindow',
    );
    expect(newWindow).toHaveBeenCalledWith({ connectionId: prodEu });
    expect(app.shell.workspace.activeConnectionId).toBeNull();
  });

  it('says why Move to group is disabled for the group a connection is already in', async () => {
    app = await mountConnections();
    key(await waitFor(`connections.tree.menu.${prodEu}`), 'Enter');
    await settle();
    key(await waitFor('connections.tree.menuItem.moveTo'), 'ArrowRight');
    await settle();
    const reason = (group: string): string | null =>
      byTestId(`connections.tree.menuItem.moveTo.${group}.reason`)?.textContent?.trim() ?? null;
    await waitFor(`connections.tree.menuItem.moveTo.${GROUP_IDS.shop}`);
    expect(reason(GROUP_IDS.shop)).toBe('Already in this group');
    expect(
      byTestId(`connections.tree.menuItem.moveTo.${GROUP_IDS.shop}`)?.hasAttribute('data-disabled'),
    ).toBe(true);
    expect(reason(GROUP_IDS.local)).toBeNull();
    expect(
      byTestId(`connections.tree.menuItem.moveTo.${GROUP_IDS.local}`)?.hasAttribute('data-disabled'),
    ).toBe(false);
  });

  it('says why Export connections is disabled once there is nothing to export', async () => {
    app = await mountConnections();
    key(await waitFor('connections.welcome.more'), 'Enter');
    await settle();
    const reason = (): string | null =>
      byTestId('connections.welcome.export.reason')?.textContent?.trim() ?? null;
    expect((await waitFor('connections.welcome.export')).hasAttribute('data-disabled')).toBe(false);
    expect(reason()).toBeNull();
    app.shell.connections.connections = [];
    await settle();
    expect(reason()).toBe('No connections to export');
    expect(byTestId('connections.welcome.export')?.hasAttribute('data-disabled')).toBe(true);
  });

  it('exports connection files without secrets and imports them back', async () => {
    app = await mountConnections();
    await pickMenu('connections.welcome.more', 'connections.welcome.export');
    await type(await waitFor('shell.dialog.input'), '/tmp/all.json');
    await click('shell.dialog.confirm');
    const text = app.mock.state.files.get('/tmp/all.json') ?? '';
    expect((JSON.parse(text) as { connections: unknown[] }).connections).toHaveLength(4);
    expect(text).not.toContain('storedSecrets');

    await pickMenu('connections.welcome.import', 'connections.welcome.importFile');
    await type(await waitFor('shell.dialog.input'), '/tmp/all.json');
    await click('shell.dialog.confirm');
    expect(app.mock.state.connections.size).toBe(8);
    expect(document.body.textContent).toContain('Imported 4 connections');
  });
});

describe('contributions', () => {
  // WP 3.6, CONS-3: a failing contribution put its raw, untranslated error message in the toast's title.
  // CONS-16: the error itself goes in an ErrorBlock, in a dialog, not as a toast's plain text.
  it('reports a failing menu command with a localized title and the error in an ErrorBlock', async () => {
    app = await mountConnections({
      extra: [
        {
          applet: 'database',
          feature: defineFeature({
            id: 'extra',
            commands: [
              {
                id: 'extra.boom',
                title: 'x.boom',
                run: () => {
                  throw suiteError('CONNECTION_REFUSED', 'socket hang up');
                },
              },
            ],
            menus: [{ menu: 'welcomeActions', command: 'extra.boom' }],
          }),
        },
      ],
      catalogs: [{ x: { boom: 'Boom' } }],
    });
    const shown: unknown[] = [];
    app.shell.toasts.show = (toast) => void shown.push(toast);
    await pickMenu('connections.welcome.more', 'connections.welcome.action.extra.boom');
    await settle();
    expect(shown).toEqual([]);
    const dialog = await waitFor('shared.errorDialog');
    expect(dialog.textContent).toContain("Couldn't run Boom");
    expect(dialog.querySelector('[data-testid="shared.errorBlock"]')?.textContent).toContain(
      'socket hang up',
    );
    expect(dialog.textContent).toContain('CONNECTION_REFUSED');
  });

  it('renders welcomeActions and connectionContext contributions from other features', async () => {
    const ran: unknown[] = [];
    app = await mountConnections({
      extra: [
        {
          applet: 'database',
          feature: defineFeature({
            id: 'extra',
            commands: [
              { id: 'extra.hello', title: 'x.hello', run: () => void ran.push('hello') },
              { id: 'extra.inspect', title: 'x.inspect', run: (args) => void ran.push(args) },
            ],
            menus: [
              { menu: 'welcomeActions', command: 'extra.hello' },
              {
                menu: 'connectionContext',
                command: 'extra.inspect',
                args: (ctx) => ({ id: ctx.target?.connectionId }),
              },
            ],
          }),
        },
      ],
      catalogs: [{ x: { hello: 'Say hello', inspect: 'Inspect' } }],
    });
    await pickMenu('connections.welcome.more', 'connections.welcome.action.extra.hello');
    await pickMenu(`connections.tree.menu.${prodEu}`, 'connections.tree.menuItem.extra.inspect');
    expect(ran).toEqual(['hello', { id: prodEu }]);
  });
});

// Design-language D4: one primary action on the welcome view, and it runs connections.new (the first run's is in
// start-page.test.ts).
describe('the primary action', () => {
  const primaries = (): Element[] => primaryButtons(byTestId('connections.welcome'));

  it('is New connection when connections exist', async () => {
    app = await mountConnections();
    expect(primaries().map((b) => b.getAttribute('data-testid'))).toEqual(['connections.welcome.new']);
  });
});
