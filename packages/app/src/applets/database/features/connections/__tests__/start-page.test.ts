import type { ConnectionConfig } from '@suite/contracts';
import { PROJECT_IDS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { primaryButtons } from '#app/shared/components/__tests__/buttons';
import type { FeatureDefinition } from '#app/shell/types';
import { linkToWindowProject } from '../composables/project-link';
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
  type TestApp,
} from './helpers';

// The start page as the list of databases (UI design pass, UI-4a, board NebList): the page header with one main action
// and a ··· menu, search, the list grouped by project, the quiet notice about other apps' connections, and the first
// run.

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

/** Marks a connection as opened `minutes` ago. */
async function openedAgo(testApp: TestApp, id: string, minutes: number): Promise<void> {
  const config = testApp.mock.state.connections.get(id) as ConnectionConfig;
  config.lastUsedAt = new Date(Date.now() - minutes * 60_000).toISOString();
  await testApp.shell.connections.refresh(testApp.shell.core.client);
  await settle();
}

async function until(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out');
    await settle(10);
  }
}

const shop = `project:${PROJECT_IDS.shop}`;

describe('header', () => {
  it('is titled Databases and says how many are saved, in words', async () => {
    app = await mountConnections();
    expect(text('connections.welcome.title')).toBe('Databases');
    expect(text('connections.welcome.summary')).toBe('4 saved connections.');
  });

  it("says how many databases the window's Project has", async () => {
    app = await mountConnections({ scenario: 'projects', settings: { 'labs.projects': true } });
    app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.shop, environmentKey: 'local' });
    await until(() => text('connections.welcome.summary').includes('shop'));
    expect(text('connections.welcome.summary')).toBe('3 databases in shop.');
  });

  it('keeps one main action, Add a database, with its shortcut', async () => {
    app = await mountConnections();
    expect(primaryButtons(byTestId('connections.welcome')).map((b) => b.getAttribute('data-testid'))).toEqual(
      ['connections.welcome.new'],
    );
    expect(text('connections.welcome.new')).toContain('Add a database');
    expect(
      byTestId('connections.welcome.new')?.querySelector('[data-testid="shared.shortcut.connections.new"]'),
    ).not.toBeNull();
    await click('connections.welcome.new');
    expect(useConnectionsUiStore().form).toMatchObject({ connectionId: null });
  });

  it('puts New group, importing and exporting in the ··· menu', async () => {
    app = await mountConnections();
    expect(byTestId('connections.welcome.header.more')?.getAttribute('aria-label')).toBe(
      'More ways to add databases',
    );
    await pickMenu('connections.welcome.header.more', 'connections.welcome.newGroup');
    expect(await waitFor('shell.dialog.input')).not.toBeNull();
    await click('shell.dialog.cancel');
    key(await waitFor('connections.welcome.header.more'), 'Enter');
    await settle();
    expect(byTestId('connections.welcome.importFile')).not.toBeNull();
    expect(byTestId('connections.welcome.export')).not.toBeNull();
    expect(byTestId('connections.welcome.importExternal')).toBeNull();
  });

  it('offers bringing in connections from other apps only when that command exists', async () => {
    const ran: [string, unknown][] = [];
    app = await mountConnections({
      extra: [recorder(['connections.importExternal'], ran)],
      catalogs: [{ x: { command: 'X' } }],
    });
    await pickMenu('connections.welcome.header.more', 'connections.welcome.importExternal');
    expect(ran).toEqual([['connections.importExternal', undefined]]);
  });
});

describe('search', () => {
  it('finds databases by name, host, database, file or environment, and the clear button empties it', async () => {
    app = await mountConnections();
    expect(byTestId('connections.welcome.search')?.getAttribute('placeholder')).toBe('Find a database');
    await type(await waitFor('connections.welcome.search'), 'production');
    expect(visibleRows()).toEqual([GROUP_IDS.shop, prodEu]);
    await click('connections.welcome.search.clear');
    expect((byTestId('connections.welcome.search') as HTMLInputElement).value).toBe('');
    expect(visibleRows()).toContain(localSqlite);
  });

  it('says when nothing matches, with a way to clear the search', async () => {
    app = await mountConnections();
    await type(await waitFor('connections.welcome.search'), 'nothing like this');
    expect(byTestId('connections.tree.noMatches')).not.toBeNull();
    await click('connections.tree.noMatches.clear');
    expect(visibleRows()).toContain(localSqlite);
  });
});

// UI design pass principle 9 (UI-19): a Project is a workspace. With one open, the page lists its databases, flat;
// under No project, the databases in no Project, in their groups; with the Projects lab off, every one.
describe('scoped to the Project', () => {
  it("lists only the window's Project's databases, flat", async () => {
    app = await mountConnections({ scenario: 'projects', settings: { 'labs.projects': true } });
    app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.shop, environmentKey: 'local' });
    await until(() => visibleRows().length === 3);
    expect([...visibleRows()].sort()).toEqual([localSqlite, prodEu, stagingShop].sort());
    expect(byTestId('connections.tree.row.unlinked')).toBeNull();
    expect(byTestId(`connections.tree.row.${shop}`)).toBeNull();
  });

  it('lists only the databases in no Project under No project, leaving out groups the Projects emptied', async () => {
    app = await mountConnections({ scenario: 'projects', settings: { 'labs.projects': true } });
    await until(() => visibleRows().length === 2);
    expect(visibleRows()).toEqual([GROUP_IDS.local, devMaria]);
  });

  it('lists every database in its group with the Projects lab off', async () => {
    app = await mountConnections({ scenario: 'projects', settings: { 'labs.projects': false } });
    await settle(50);
    expect(visibleRows()[0]).toBe(GROUP_IDS.shop);
    expect(visibleRows()).toContain(devMaria);
  });

  it('follows links changed in another window', async () => {
    app = await mountConnections({ scenario: 'projects', settings: { 'labs.projects': true } });
    await until(() => visibleRows().includes(devMaria));
    await app.mock.createClient({ windowId: 'w-other' }).projects.link({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
      applet: 'database',
      kind: 'connection',
      targetId: devMaria,
    });
    // Every database is in the Project now: nothing is left under No project.
    await until(() => visibleRows().length === 0);
  });

  it('links a database created while a Project is open to it, in the environment with its tag', async () => {
    app = await mountConnections({ scenario: 'projects', settings: { 'labs.projects': true } });
    app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.shop, environmentKey: 'local' });
    await until(() => visibleRows().length === 3);
    const config = await app.shell.core.client.connections.get({ id: devMaria });
    const { id, ...rest } = config;
    const created = await app.shell.core.client.connections.save({
      draft: { ...rest, name: 'shop-prod-copy', environment: 'production' },
    });
    expect(created.id).not.toBe(id);
    await linkToWindowProject(app.shell.core.client, created);
    const production = await app.shell.core.client.projects.resolve({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'production',
    });
    expect(production.links.map((link) => link.targetId)).toContain(created.id);
  });
});

describe('a row', () => {
  it('shows the engine, the environment as a badge, and SSH, where and read-only as chips (board NebList)', async () => {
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
    await until(() => text(`connections.tree.about.${prodEu}`) === 'PostgreSQL');
    const chips = (id: string): string[] =>
      [...(byTestId(`connections.tree.chips.${id}`)?.querySelectorAll('[data-slot="chip"]') ?? [])].map(
        (chip) => chip.textContent?.trim() ?? '',
      );
    expect(chips(prodEu)).toEqual(['through bastion-eu', 'SSH', 'read-only']);
    expect(text(`connections.tree.about.${devMaria}`)).toBe('MariaDB');
    expect(chips(devMaria)).toEqual(['root@localhost:3306']);
    expect(chips(localSqlite)).toEqual(['~/Projects/shop/local.sqlite']);
    const row = byTestId(`connections.tree.row.${prodEu}`);
    expect(
      row?.querySelector('[data-testid="shared.environmentBadge.production"]')?.textContent?.trim(),
    ).toBe('Production');
    expect(
      row?.querySelector('[data-testid="connections.tree.engineTile"]')?.getAttribute('style'),
    ).toContain('--tile: var(--applet-database)');
    expect(row?.querySelector('[data-testid="connections.tree.target"]')?.textContent).toBe(
      'shop_ro@db-eu-private.internal:5432 via bastion-eu',
    );
  });

  it('says when it was last opened', async () => {
    app = await mountConnections();
    await openedAgo(app, devMaria, 0);
    const lastUsed = (id: string): string =>
      byTestId(`connections.tree.row.${id}`)
        ?.querySelector('[data-testid="connections.tree.lastUsed"]')
        ?.textContent?.trim() ?? '';
    expect(lastUsed(devMaria)).toBe('Opened just now');
    expect(lastUsed(localSqlite)).toBe('Never opened');
  });

  it("dots the environment badge in its environment's colour, or the connection's own", async () => {
    app = await mountConnections();
    const dot = byTestId(`connections.tree.row.${prodEu}`)?.querySelector<HTMLElement>(
      '[data-testid="shared.environmentBadge.dot"]',
    );
    expect(dot?.getAttribute('style')).toContain('var(--env-production)');
  });

  it('opens a connection with a click on its name', async () => {
    app = await mountConnections();
    await click(`connections.tree.name.${localSqlite}`);
    await settle(50);
    expect(app.shell.workspace.activeConnectionId).toBe(localSqlite);
  });

  it('gives each group header its count and environments, and a way to add a database to it', async () => {
    app = await mountConnections();
    const group = byTestId(`connections.tree.row.${GROUP_IDS.shop}`);
    const description = document.getElementById(group?.getAttribute('aria-describedby') ?? '');
    expect(description?.textContent).toBe('2 connections: Production, Staging');
    await click(`connections.tree.add.${GROUP_IDS.shop}`);
    expect(useConnectionsUiStore().form).toMatchObject({ connectionId: null, groupId: GROUP_IDS.shop });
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

describe("other apps' connections", () => {
  it('shows a quiet notice naming the apps with connections, and Bring them in opens the import', async () => {
    const ran: [string, unknown][] = [];
    const found = APPS.map((a) =>
      a.source === 'dbeaver' ? { ...a, status: 'found', found: true, count: 2 } : a,
    );
    app = await mountConnections({
      extra: [
        recorder(['importConnections.detect', 'connections.importExternal'], ran, {
          'importConnections.detect': found,
        }),
      ],
      catalogs: [{ x: { command: 'X' } }],
    });
    const notice = await waitFor('connections.importNotice');
    expect(notice.textContent?.replace(/\s+/g, ' ')).toContain(
      '8 connections found in TablePlus and DBeaver',
    );
    await click('connections.importNotice.action');
    expect(ran.at(-1)).toEqual(['connections.importExternal', undefined]);
    // Once asked, it stays quiet until another app turns up.
    expect(byTestId('connections.importNotice')).toBeNull();
  });

  it('opens the import at the app when only one has connections', async () => {
    const ran: [string, unknown][] = [];
    app = await mountConnections({
      extra: [
        recorder(['importConnections.detect', 'connections.importExternal'], ran, {
          'importConnections.detect': APPS,
        }),
      ],
      catalogs: [{ x: { command: 'X' } }],
    });
    expect((await waitFor('connections.importNotice')).textContent?.replace(/\s+/g, ' ')).toContain(
      '6 connections found in TablePlus',
    );
    await click('connections.importNotice.action');
    expect(ran.at(-1)).toEqual(['connections.importExternal', { source: 'tableplus' }]);
  });

  it('shows nothing when no app has connections, or without the import feature', async () => {
    app = await mountConnections({
      extra: [
        recorder(['importConnections.detect'], [], {
          'importConnections.detect': APPS.filter((a) => a.status !== 'found'),
        }),
      ],
      catalogs: [{ x: { command: 'X' } }],
    });
    await settle(50);
    expect(byTestId('connections.importNotice')).toBeNull();
    app.unmount();
    app = await mountConnections();
    await settle(50);
    expect(byTestId('connections.importNotice')).toBeNull();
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
