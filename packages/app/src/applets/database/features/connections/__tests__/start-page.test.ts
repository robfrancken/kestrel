import type { ConnectionConfig } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { primaryButtons } from '#app/shared/components/__tests__/buttons';
import type { FeatureDefinition } from '#app/shell/types';
import { useConnectionsUiStore } from '../stores/ui';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  GROUP_IDS,
  mountConnections,
  pickMenu,
  settle,
  type,
  visibleRows,
  waitFor,
  type TestApp,
} from './helpers';

// The redesigned start page (start-page brief, approved design 2026-10-18): header, search and environment filter,
// "Jump back in", the grouped list with its columns, the side column, and the first run.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const { prodEu, stagingShop, devMaria, localSqlite } = CONNECTION_IDS;
const text = (id: string): string => byTestId(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

/** Records the commands other features would own, with their arguments. */
function recorder(ids: string[], ran: [string, unknown][], answers: Record<string, unknown> = {}) {
  return {
    applet: 'database',
    feature: {
      id: 'recorder',
      commands: ids.map((id) => ({
        id,
        title: 'x.command',
        palette: false,
        run: (args: unknown) => {
          ran.push([id, args]);
          return answers[id];
        },
      })),
    } satisfies FeatureDefinition,
  };
}

/** One app in each state importConnections.detect reports (ROB-130). */
const APPS = [
  { source: 'tableplus', name: 'TablePlus', status: 'found', found: true, count: 6 },
  { source: 'dbeaver', name: 'DBeaver', status: 'notFound', found: false, count: null },
  {
    source: 'beekeeper',
    name: 'Beekeeper Studio',
    status: 'unavailable',
    found: true,
    count: null,
    reason: "app.db didn't answer within 5 seconds",
  },
  { source: 'sequelAce', name: 'Sequel Ace', status: 'chooseFile', found: false, count: null },
];

/** Marks connections as opened, newest first, ten minutes apart. */
async function openedRecently(testApp: TestApp, ids: string[]): Promise<void> {
  const now = Date.now();
  ids.forEach((id, i) => {
    const config = testApp.mock.state.connections.get(id) as ConnectionConfig;
    config.lastUsedAt = new Date(now - (i + 1) * 600_000).toISOString();
  });
  await testApp.shell.connections.refresh(testApp.shell.core.client);
  await settle();
}

describe('header', () => {
  it('names the applet and says how many connections and groups there are', async () => {
    app = await mountConnections();
    expect(text('connections.welcome.summary')).toContain('4 connections in 2 groups');
  });

  it('keeps one primary action, New connection, with its shortcut', async () => {
    app = await mountConnections();
    expect(primaryButtons(byTestId('connections.welcome')).map((b) => b.getAttribute('data-testid'))).toEqual(
      ['connections.welcome.new'],
    );
    expect(
      byTestId('connections.welcome.new')?.querySelector('[data-testid="shared.shortcut.connections.new"]'),
    ).not.toBeNull();
  });

  it('labels the New group icon button for screen readers', async () => {
    app = await mountConnections();
    expect(byTestId('connections.welcome.newGroup')?.getAttribute('aria-label')).toBe('New connection group');
  });

  it('offers Import from other apps in the Import menu only when that command exists', async () => {
    app = await mountConnections();
    await pickMenu('connections.welcome.import', 'connections.welcome.importFile');
    expect(byTestId('connections.welcome.importExternal')).toBeNull();
    await click('shell.dialog.cancel');
    app.unmount();

    const ran: [string, unknown][] = [];
    app = await mountConnections({
      extra: [recorder(['connections.importExternal'], ran)],
      catalogs: [{ x: { command: 'X' } }],
    });
    await pickMenu('connections.welcome.import', 'connections.welcome.importExternal');
    expect(ran).toEqual([['connections.importExternal', undefined]]);
  });
});

describe('search and the environment filter', () => {
  it('offers All and only the environments in use, with counts, as toggle buttons', async () => {
    app = await mountConnections();
    const chips = [...document.querySelectorAll<HTMLElement>('[data-testid^="connections.welcome.env."]')];
    expect(chips.map((c) => c.dataset.testid)).toEqual([
      'connections.welcome.env.all',
      'connections.welcome.env.production',
      'connections.welcome.env.staging',
      'connections.welcome.env.development',
      'connections.welcome.env.local',
    ]);
    expect(text('connections.welcome.env.all')).toBe('All 4');
    expect(text('connections.welcome.env.production')).toBe('Production 1');
    expect(chips.map((c) => c.getAttribute('aria-pressed'))).toEqual([
      'true',
      'false',
      'false',
      'false',
      'false',
    ]);
    expect(byTestId('connections.welcome.envFilter')?.getAttribute('role')).toBe('group');
  });

  it('filters by environment, hides the recents and titles the list Results, N of M', async () => {
    app = await mountConnections();
    expect(text('connections.list.title')).toBe('All connections');
    expect(text('connections.list.count')).toBe('4');
    expect(byTestId('connections.recent')).not.toBeNull();

    await click('connections.welcome.env.production');
    expect(visibleRows()).toEqual([GROUP_IDS.shop, prodEu]);
    expect(byTestId('connections.welcome.env.production')?.getAttribute('aria-pressed')).toBe('true');
    expect(text('connections.list.title')).toBe('Results');
    expect(text('connections.list.count')).toBe('1 of 4');
    expect(byTestId('connections.recent')).toBeNull();

    await click('connections.welcome.env.all');
    expect(visibleRows()).toContain(devMaria);
    expect(byTestId('connections.recent')).not.toBeNull();
  });

  it('searching hides the recents too, and the clear button empties the search', async () => {
    app = await mountConnections();
    await type(await waitFor('connections.welcome.search'), 'staging-db');
    expect(byTestId('connections.recent')).toBeNull();
    expect(text('connections.list.count')).toBe('1 of 4');
    await click('connections.welcome.search.clear');
    expect((byTestId('connections.welcome.search') as HTMLInputElement).value).toBe('');
    expect(visibleRows()).toContain(localSqlite);
  });
});

describe('Jump back in', () => {
  it('shows the four most recently opened connections, newest first, with what they are', async () => {
    app = await mountConnections();
    await openedRecently(app, [stagingShop, devMaria, localSqlite, prodEu]);
    const cards = [...document.querySelectorAll<HTMLElement>('[data-testid^="connections.recent.card."]')];
    expect(cards.map((c) => c.dataset.testid?.slice('connections.recent.card.'.length))).toEqual([
      stagingShop,
      devMaria,
      localSqlite,
      prodEu,
    ]);
    const card = text(`connections.recent.card.${stagingShop}`);
    expect(card).toContain('MY');
    expect(card).toContain('staging-shop');
    expect(card).toContain('shop_app@staging-db.example.com:3306');
    expect(card).toContain('Staging');
    expect(card).toContain('Confirm writes');
    expect(card).toMatch(/Opened \d+ minutes ago/);
  });

  it('says "just now" and "yesterday" as part of the sentence', async () => {
    app = await mountConnections();
    const now = Date.now();
    const config = (id: string) => app?.mock.state.connections.get(id) as ConnectionConfig;
    config(stagingShop).lastUsedAt = new Date(now).toISOString();
    config(devMaria).lastUsedAt = new Date(now - 30 * 3_600_000).toISOString();
    await app.shell.connections.refresh(app.shell.core.client);
    await settle();
    expect(text(`connections.recent.card.${stagingShop}`)).toContain('Opened just now');
    expect(text(`connections.recent.card.${devMaria}`)).toContain('Opened yesterday');
  });

  it('never shows more than four', async () => {
    app = await mountConnections();
    const core = app.shell.core.client;
    const extra = await core.connections.duplicate({ id: prodEu });
    await openedRecently(app, [stagingShop, devMaria, localSqlite, prodEu, extra.id]);
    expect(document.querySelectorAll('[data-testid^="connections.recent.card."]')).toHaveLength(4);
  });

  it('outlines a production card', async () => {
    app = await mountConnections();
    expect(byTestId(`connections.recent.card.${prodEu}`)?.dataset.production).toBe('true');
  });

  it('opens the connection from its name', async () => {
    app = await mountConnections();
    await click(`connections.recent.${prodEu}`);
    // prod-eu asks about its first hop's host key before it opens.
    await waitFor('connections.prompt.hostKey');
    expect(useConnectionsUiStore().opening?.connectionId).toBe(prodEu);
  });

  it('opens a new query or browses tables on the connection, through their commands', async () => {
    const ran: [string, unknown][] = [];
    app = await mountConnections({
      extra: [recorder(['query.newTab', 'openAnything.show'], ran)],
      catalogs: [{ x: { command: 'X' } }],
    });
    await openedRecently(app, [localSqlite]);
    await click(`connections.recent.${localSqlite}.newQuery`);
    await settle(50);
    expect(app.shell.workspace.activeConnectionId).toBe(localSqlite);
    expect(ran).toEqual([['query.newTab', { connectionId: localSqlite }]]);

    app.shell.workspace.setActiveConnection(null);
    await settle();
    await click(`connections.recent.${localSqlite}.browse`);
    await settle(50);
    expect(ran.at(-1)).toEqual(['openAnything.show', { query: '' }]);
  });

  it('shows an action only when its command exists', async () => {
    app = await mountConnections();
    expect(byTestId(`connections.recent.${prodEu}.newQuery`)).toBeNull();
    expect(byTestId(`connections.recent.${prodEu}.browse`)).toBeNull();
  });
});

describe('All connections', () => {
  it('has column headers', async () => {
    app = await mountConnections();
    const columns = [...(byTestId('connections.tree.columns')?.children ?? [])].map((c) => c.textContent);
    expect(columns).toEqual(['Name', 'Where', 'Safety', 'Last used', '']);
    expect(byTestId('connections.tree.columns')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('shows the engine, where, SSH and TLS, the effective safety level and last used on a row', async () => {
    app = await mountConnections({
      settings: {
        'safety.defaultLevels': {
          local: 'off',
          development: 'off',
          testing: 'confirmDestructive',
          staging: 'confirmWrites',
          production: 'readOnly',
        },
      },
    });
    const cell = (id: string, part: string): string =>
      byTestId(`connections.tree.row.${id}`)
        ?.querySelector(`[data-testid="connections.tree.${part}"]`)
        ?.textContent?.trim() ?? '';
    const has = (id: string, part: string): boolean =>
      byTestId(`connections.tree.row.${id}`)?.querySelector(`[data-testid="connections.tree.${part}"]`) !==
      null;
    expect(cell(prodEu, 'engine')).toBe('PG');
    expect(cell(prodEu, 'target')).toBe('shop_ro@db-eu-private.internal:5432 via bastion-eu');
    expect(has(prodEu, 'ssh')).toBe(true);
    expect(has(prodEu, 'tls')).toBe(true);
    expect(cell(prodEu, 'safety')).toBe('Read-only');
    expect(cell(devMaria, 'safety')).toBe('Off');
    expect(has(devMaria, 'ssh')).toBe(false);
    expect(has(devMaria, 'tls')).toBe(false);
    expect(cell(localSqlite, 'target')).toBe('~/Projects/shop/local.sqlite');
    expect(cell(localSqlite, 'lastUsed')).toBe('Never');
  });

  it("names a row's TLS: required, or verified", async () => {
    app = await mountConnections();
    const tls = (id: string): string | null | undefined =>
      byTestId(`connections.tree.row.${id}`)
        ?.querySelector('[data-testid="connections.tree.tls"]')
        ?.getAttribute('aria-label');
    expect(tls(prodEu)).toBe('Requires TLS');
    expect(tls(stagingShop)).toBe('TLS, certificate verified');
  });

  it('gives each group header its count and environments, and a New connection button for that group', async () => {
    app = await mountConnections();
    const group = byTestId(`connections.tree.row.${GROUP_IDS.shop}`);
    expect(group?.querySelector('[data-testid="connections.tree.count"]')?.textContent).toBe('2');
    const description = document.getElementById(group?.getAttribute('aria-describedby') ?? '');
    expect(description?.textContent).toBe('2 connections: Production, Staging');
    await click(`connections.tree.add.${GROUP_IDS.shop}`);
    expect(useConnectionsUiStore().form).toMatchObject({ connectionId: null, groupId: GROUP_IDS.shop });
  });

  it('opens a connection with a click on its name', async () => {
    app = await mountConnections();
    await click(`connections.tree.name.${localSqlite}`);
    await settle(50);
    expect(app.shell.workspace.activeConnectionId).toBe(localSqlite);
  });

  it('lists connections outside any group under "Not in a group", which takes drops', async () => {
    app = await mountConnections();
    const core = app.shell.core.client;
    const loose = await core.connections.duplicate({ id: localSqlite });
    await core.connections.move({ items: [{ id: loose.id, groupId: null, order: 0 }] });
    await app.shell.connections.refresh(core);
    await settle();
    expect(visibleRows().slice(-2)).toEqual(['ungrouped', loose.id]);
    expect(text('connections.tree.row.ungrouped')).toContain('Not in a group');

    const from = await waitFor(`connections.tree.row.${devMaria}`);
    const to = await waitFor('connections.tree.row.ungrouped');
    from.dispatchEvent(new Event('dragstart', { bubbles: true }));
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.assign(drop, { offsetY: 12 });
    to.dispatchEvent(drop);
    from.dispatchEvent(new Event('dragend', { bubbles: true }));
    await settle();
    expect(app.mock.state.connections.get(devMaria)?.groupId).toBeNull();
    expect(visibleRows().slice(-3)).toEqual(['ungrouped', loose.id, devMaria]);
  });
});

describe('the side column', () => {
  it('lists the apps the import feature found, each with Import, and names the ones it did not', async () => {
    const ran: [string, unknown][] = [];
    app = await mountConnections({
      extra: [
        recorder(['importConnections.detect', 'connections.importExternal'], ran, {
          'importConnections.detect': APPS,
        }),
      ],
      catalogs: [{ x: { command: 'X' } }],
    });
    await waitFor('connections.import.app.tableplus');
    expect(text('connections.import.app.tableplus')).toContain('TablePlus');
    expect(text('connections.import.app.tableplus')).toContain('6 connections');
    expect(text('connections.import.notFound')).toContain('DBeaver');
    expect(byTestId('connections.import.app.dbeaver')).toBeNull();
    await click('connections.import.app.tableplus.import');
    expect(ran.at(-1)).toEqual(['connections.importExternal', { source: 'tableplus' }]);
  });

  it('says why an app it found is unavailable, and still offers Import to try again', async () => {
    const ran: [string, unknown][] = [];
    app = await mountConnections({
      extra: [
        recorder(['importConnections.detect', 'connections.importExternal'], ran, {
          'importConnections.detect': APPS,
        }),
      ],
      catalogs: [{ x: { command: 'X' } }],
    });
    await waitFor('connections.import.app.beekeeper.reason');
    expect(text('connections.import.app.beekeeper.reason')).toBe("app.db didn't answer within 5 seconds");
    await click('connections.import.app.beekeeper.import');
    expect(ran.at(-1)).toEqual(['connections.importExternal', { source: 'beekeeper' }]);
  });

  it('offers Import from an app whose file the user chooses, which opens the wizard at it', async () => {
    const ran: [string, unknown][] = [];
    app = await mountConnections({
      extra: [
        recorder(['importConnections.detect', 'connections.importExternal'], ran, {
          'importConnections.detect': APPS,
        }),
      ],
      catalogs: [{ x: { command: 'X' } }],
    });
    await waitFor('connections.import.app.sequelAce.chooseFile');
    expect(text('connections.import.app.sequelAce.chooseFile')).toBe('Import from Sequel Ace…');
    expect(byTestId('connections.import.app.sequelAce.import')).toBeNull();
    expect(text('connections.import.notFound')).not.toContain('Sequel Ace');
    await click('connections.import.app.sequelAce.chooseFile');
    expect(ran.at(-1)).toEqual(['connections.importExternal', { source: 'sequelAce' }]);
  });

  it('still offers the connections file import without the import feature, and says it adds them at once', async () => {
    app = await mountConnections();
    expect(document.querySelectorAll('[data-testid^="connections.import.app."]')).toHaveLength(0);
    const file = byTestId('connections.import.file');
    expect(file?.textContent).toContain('connections file…');
    expect(file?.title).toContain('added right away');
    await click('connections.import.file');
    expect(await waitFor('shell.dialog.input')).not.toBeNull();
  });

  it('builds the Keyboard card from the commands that exist and their real keys', async () => {
    app = await mountConnections();
    const rows = [...document.querySelectorAll<HTMLElement>('[data-testid^="connections.keys."]')];
    expect(rows.map((r) => r.dataset.testid)).toEqual([
      'connections.keys.connections.new',
      'connections.keys.app.commandPalette',
    ]);
    expect(rows[0]?.querySelector('[data-testid="shared.shortcut.connections.new"]')?.textContent).toMatch(
      /N/,
    );
  });
});

describe('the first run', () => {
  it('invites the first connection with one tile per installed driver', async () => {
    app = await mountConnections({ scenario: 'empty' });
    expect(text('connections.firstRun.title')).toBe('Connect your first database');
    await waitFor('connections.firstRun.engine.sqlite');
    const tiles = [
      ...document.querySelectorAll<HTMLElement>('[data-testid^="connections.firstRun.engine."]'),
    ];
    const drivers = await app.shell.core.client.drivers.list();
    expect(tiles.map((t) => t.dataset.testid?.slice('connections.firstRun.engine.'.length))).toEqual(
      drivers.map((d) => d.engine),
    );
    expect(text('connections.firstRun.engine.postgres')).toContain('Host, port and database');
    expect(text('connections.firstRun.engine.sqlite')).toContain('A file on this computer');
    await click('connections.firstRun.engine.mysql');
    expect(useConnectionsUiStore().form).toMatchObject({ connectionId: null, initial: { engine: 'mysql' } });
  });

  it('opens the form filled in from a pasted URL, and never stores its password unless asked', async () => {
    app = await mountConnections({ scenario: 'empty' });
    const ui = useConnectionsUiStore();
    await type(await waitFor('connections.firstRun.url'), 'postgres://bob:s3cret@db.example.com:5433/shop');
    await click('connections.firstRun.continue');
    expect(ui.form).toMatchObject({
      connectionId: null,
      quickConnect: true,
      initial: {
        engine: 'postgres',
        host: 'db.example.com',
        port: 5433,
        database: 'shop',
        user: 'bob',
        secretPolicy: { dbPassword: 'ask' },
      },
    });
    expect(JSON.stringify(ui.form)).not.toContain('s3cret');
  });

  it("says why a URL can't be read, and opens nothing", async () => {
    app = await mountConnections({ scenario: 'empty' });
    await type(await waitFor('connections.firstRun.url'), 'gopher://nope');
    await click('connections.firstRun.continue');
    expect(text('connections.firstRun.urlError')).not.toBe('');
    expect(useConnectionsUiStore().form).toBeNull();
  });

  it('lists every app the import feature checked, and the two shortcuts', async () => {
    app = await mountConnections({
      scenario: 'empty',
      extra: [recorder(['importConnections.detect'], [], { 'importConnections.detect': APPS })],
      catalogs: [{ x: { command: 'X' } }],
    });
    await waitFor('connections.import.app.dbeaver');
    expect(text('connections.import.app.dbeaver')).toContain('Not found');
    expect(byTestId('connections.import.app.dbeaver.import')).toBeNull();
    expect(text('connections.import.app.beekeeper.reason')).toBe("app.db didn't answer within 5 seconds");
    expect(text('connections.import.app.sequelAce.chooseFile')).toBe('Import from Sequel Ace…');
    expect(byTestId('connections.import.file')).not.toBeNull();
    const keys = byTestId('connections.firstRun.keys');
    expect(keys?.querySelector('[data-testid="shared.shortcut.connections.new"]')).not.toBeNull();
    expect(keys?.querySelector('[data-testid="shared.shortcut.app.commandPalette"]')).not.toBeNull();
  });

  it('keeps New connection, as the first shortcut, opening a blank form', async () => {
    app = await mountConnections({ scenario: 'empty' });
    const button = await waitFor('connections.welcome.new');
    expect(byTestId('connections.firstRun.keys')?.contains(button)).toBe(true);
    await click('connections.welcome.new');
    expect(useConnectionsUiStore().form).toMatchObject({ connectionId: null });
  });

  it('has one primary action: Continue', async () => {
    app = await mountConnections({ scenario: 'empty' });
    await waitFor('connections.firstRun.continue');
    expect(primaryButtons(byTestId('connections.welcome')).map((b) => b.getAttribute('data-testid'))).toEqual(
      ['connections.firstRun.continue'],
    );
  });
});
