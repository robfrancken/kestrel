import { FileText } from '@lucide/vue';
import { afterEach, describe, expect, it } from 'vitest';
import { ref } from 'vue';

import { headerLine } from '../composables/header-line';
import { versionLabel } from '../composables/version-label';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  eventually,
  mountExplorer,
  openInExplorer,
  settle,
  waitFor,
  type TestApp,
  useLayoutStub,
} from './helpers';

// The connection header's polish (WP 3.6): a placeholder when no database is chosen, and the engine's name before a
// bare server version.

useLayoutStub();
let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('versionLabel', () => {
  it("prefixes the engine's name unless the version already has it", () => {
    expect(versionLabel('9.3.0', 'MySQL')).toBe('MySQL 9.3.0');
    expect(versionLabel('PostgreSQL 17.2', 'PostgreSQL')).toBe('PostgreSQL 17.2');
    expect(versionLabel('11.8.2-MariaDB-ubu2404', 'MariaDB')).toBe('11.8.2-MariaDB-ubu2404');
    expect(versionLabel('3.50.4', null)).toBe('3.50.4');
  });
});

describe('headerLine', () => {
  const labels = { via: (hop: string): string => `via ${hop}`, separator: '·' };
  const direct = { host: 'db.local', file: null, ssh: null };
  const hop = { alias: null, host: 'bastion', port: null, user: null, auth: 'auto' as const, keyFile: null };

  it('joins version, host and route for an SSH connection', () => {
    expect(
      headerLine('PostgreSQL 17.2', { ...direct, ssh: { hops: [hop, { ...hop, host: 'inner' }] } }, labels),
    ).toBe('PostgreSQL 17.2 · db.local · via bastion');
    expect(headerLine('X 1', { ...direct, ssh: { hops: [{ ...hop, alias: 'jump' }] } }, labels)).toBe(
      'X 1 · db.local · via jump',
    );
  });

  it('leaves the route out when direct, and shows the file for SQLite', () => {
    expect(headerLine('MySQL 9.3.0', direct, labels)).toBe('MySQL 9.3.0 · db.local');
    expect(headerLine('SQLite 3.50', { host: null, file: '/tmp/a.sqlite', ssh: null }, labels)).toBe(
      'SQLite 3.50 · /tmp/a.sqlite',
    );
  });

  it('has no dangling separators while the version is unknown', () => {
    expect(headerLine('', direct, labels)).toBe('db.local');
    expect(headerLine('', { ...direct, ssh: { hops: [hop] } }, labels)).toBe('db.local · via bastion');
  });

  it('puts the translated separator between the parts', () => {
    expect(headerLine('X 1', direct, { ...labels, separator: '|' })).toBe('X 1 | db.local');
  });
});

describe('connection header', () => {
  // The hunt of 2026-11-18, finding 14: a long connection name truncates, whole in its title.
  it("holds the connection's whole name in its title", async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.stagingShop);
    await eventually(() =>
      expect(byTestId('explorer.header.name')?.getAttribute('title')).toBe('staging-shop'),
    );
  });

  it('shows the engine name before a bare server version', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.stagingShop);
    const info = app.shell.connections.infos[CONNECTION_IDS.stagingShop];
    if (!info) throw new Error('not open');
    app.shell.connections.opened({ ...info, serverVersion: '9.3.0' });
    await eventually(() =>
      expect(byTestId('explorer.header.version')?.textContent?.trim()).toMatch(/^MySQL 9\.3\.0 · \S+/),
    );
  });

  it('refreshes the engine names when the installed drivers change (WP 5.2)', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.stagingShop);
    const info = app.shell.connections.infos[CONNECTION_IDS.stagingShop];
    if (!info) throw new Error('not open');
    app.shell.connections.opened({ ...info, serverVersion: '9.3.0' });
    await eventually(() =>
      expect(byTestId('explorer.header.version')?.textContent?.trim()).toMatch(/^MySQL /),
    );
    const ctx = app.shell.featureContext;
    const real = ctx.core;
    const listed = await real.drivers.list();
    ctx.core = new Proxy(real, {
      get: (target, prop) =>
        prop === 'drivers'
          ? {
              list: () =>
                Promise.resolve(
                  listed.map((d) => (d.engine === info.engine ? { ...d, displayName: 'Renamed SQL' } : d)),
                ),
            }
          : (Reflect.get(target, prop) as unknown),
    });
    app.mock.state.events.broadcast('plugins.changed', { ids: [] });
    await eventually(() =>
      expect(byTestId('explorer.header.version')?.textContent?.trim()).toMatch(/^Renamed SQL 9\.3\.0/),
    );
  });

  it('asks to choose a database when there is none, and still opens the switcher', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.stagingShop);
    // A MySQL server with no default schema: the connection opens without a current database.
    const info = app.shell.connections.infos[CONNECTION_IDS.stagingShop];
    if (!info) throw new Error('not open');
    app.shell.workspace.setActiveConnection(null);
    await settle();
    app.shell.connections.opened({ ...info, currentDatabase: null });
    const set = app.shell.workspace.connections.find((c) => c.connectionId === CONNECTION_IDS.stagingShop);
    if (set) set.database = null;
    app.shell.workspace.setActiveConnection(CONNECTION_IDS.stagingShop);
    await settle();
    const button = await waitFor('explorer.header.database');
    await eventually(() => expect(button.textContent).toContain('Choose a database'));
    expect(button.textContent).not.toContain('Database:');
    expect(button.querySelector('[data-testid="explorer.header.noDatabase"]')?.textContent).toContain(
      'Choose a database',
    );
    await click('explorer.header.database');
    await settle();
    await waitFor('explorer.switcher');
  });
});

// UI-4a (board NebTable): the connected database's narrow left list.
describe('the left list', () => {
  it('"← Databases" shows the list of databases and leaves the connection open', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.stagingShop);
    expect((await waitFor('explorer.back')).textContent).toBe('← Databases');
    await click('explorer.back');
    expect(app.shell.workspace.activeConnectionId).toBeNull();
    expect(app.shell.connections.infos[CONNECTION_IDS.stagingShop]).toBeDefined();
  });

  it('lists what is open on the connection, and a click brings it forward', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.stagingShop);
    expect(byTestId('explorer.open')).toBeNull();
    const tabs = app.shell.featureContext.tabs;
    const note = (text: string): string =>
      tabs.open({
        type: 'fixture.note',
        connectionId: CONNECTION_IDS.stagingShop,
        title: text,
        payload: { text },
        pinned: false,
      });
    const first = note('late orders');
    const second = note('customers');
    await settle();
    expect(byTestId(`explorer.open.${second}`)?.getAttribute('aria-current')).toBe('page');
    await click(`explorer.open.${first}`);
    expect(tabs.active()?.id).toBe(first);
    expect(byTestId(`explorer.open.${first}`)?.textContent?.trim()).toBe('Note late orders');
  });

  it("badges an open item with its tab's unsaved count (UI-21, board NebTable)", async () => {
    const pending = ref(0);
    app = await mountExplorer({
      features: [
        {
          applet: 'database',
          feature: {
            id: 'counted-stub',
            tabTypes: [
              {
                type: 'fixture.counted',
                component: () => Promise.resolve({ render: () => null }),
                icon: FileText,
                title: () => 'orders',
                status: () => (pending.value > 0 ? { modified: true, count: pending.value } : null),
              },
            ],
          },
        },
      ],
    });
    await openInExplorer(app, CONNECTION_IDS.stagingShop);
    const id = app.shell.featureContext.tabs.open({
      type: 'fixture.counted',
      connectionId: CONNECTION_IDS.stagingShop,
      title: 'orders',
      payload: {},
      pinned: false,
    });
    await settle();
    expect(byTestId(`explorer.open.${id}.count`)).toBeNull();
    pending.value = 3;
    await settle();
    expect(byTestId(`explorer.open.${id}.count`)?.textContent?.trim()).toBe('3');
    expect(byTestId(`explorer.open.${id}`)?.getAttribute('aria-label')).toBe('orders, 3 unsaved changes');
  });

  it('offers New query when the query feature is there', async () => {
    const opened: unknown[] = [];
    app = await mountExplorer({
      features: [
        {
          applet: 'database',
          feature: {
            id: 'query-stub',
            commands: [{ id: 'query.newTab', title: 'x', run: (args) => void opened.push(args ?? null) }],
          },
        },
      ],
    });
    await openInExplorer(app, CONNECTION_IDS.stagingShop);
    await click('explorer.newQuery');
    expect(opened).toHaveLength(1);
  });

  it('has no New query without the query feature, and "Find a table" in the filter', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.stagingShop);
    await waitFor('explorer.filter');
    expect(byTestId('explorer.newQuery')).toBeNull();
    expect(byTestId('explorer.filter')?.getAttribute('placeholder')).toBe('Find a table');
  });
});
