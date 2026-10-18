import { suiteError, type ConnectionConfig } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { useConnectionsUiStore } from '../stores/ui';
import {
  byTestId,
  CONNECTION_IDS,
  mountConnections,
  overrideCore,
  settle,
  waitFor,
  type TestApp,
} from './helpers';

// Home's Databases section (home design §3 item 2, approved canvas): saved connections as rows of one panel, recently
// opened first, up to twelve.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const { localSqlite, stagingShop } = CONNECTION_IDS;

const cardIds = (): string[] =>
  [...document.querySelectorAll('button[data-testid^="home.card.connection."]')].map(
    (el) => el.getAttribute('data-testid')?.slice('home.card.connection.'.length) ?? '',
  );

/** Replaces the saved connections with `count` copies of a fixture, named and used as `shape` says. */
function seed(
  current: TestApp,
  count: number,
  shape: (i: number) => Partial<ConnectionConfig> = () => ({}),
): ConnectionConfig[] {
  const base = current.shell.connections.connections[0];
  if (!base) throw new Error('no fixture connection');
  const list = Array.from({ length: count }, (_, i) => ({
    ...base,
    id: `c${String(i).padStart(2, '0')}`,
    name: `conn ${String(i).padStart(2, '0')}`,
    lastUsedAt: null,
    ...shape(i),
  }));
  current.shell.connections.connections = list;
  return list;
}

describe('the Databases section', () => {
  it('shows each connection as a row: engine, name, where, environment pill and when it was opened', async () => {
    app = await mountConnections();
    const row = await waitFor(`home.card.connection.${localSqlite}`);
    const config = app.shell.connections.byId(localSqlite);
    expect(row.textContent).toContain(config?.name);
    expect(byTestId(`home.card.connection.${localSqlite}.engine`)?.textContent?.trim()).toBe('LT');
    expect(byTestId(`home.card.connection.${localSqlite}.where`)?.textContent?.trim()).toBe(config?.file);
    expect(
      row.querySelector(`[data-testid="shared.environmentBadge.${config?.environment}"]`),
    ).not.toBeNull();
    expect(byTestId('home.section.databases')?.querySelector('h2')?.textContent?.trim()).toBe('Databases');
    // The column names are for the eye; each row's button already says what it holds.
    const columns = byTestId('home.databases.columns');
    expect(columns?.getAttribute('aria-hidden')).toBe('true');
    expect([...(columns?.children ?? [])].map((el) => el.textContent?.trim())).toEqual([
      '',
      'Name',
      'Where',
      'Environment',
      'Opened',
    ]);
    expect(byTestId('home.section.databases.count')?.textContent).toBe(
      String(app.shell.connections.connections.length),
    );
  });

  it('says where a connection points: user, host and port, the first SSH hop, or its file', async () => {
    app = await mountConnections();
    const hop = {
      alias: null,
      host: 'bastion',
      port: null,
      user: null,
      auth: 'agent',
      keyFile: null,
    } as const;
    seed(
      app,
      3,
      (i) =>
        [
          {
            engine: 'postgres',
            file: null,
            user: 'postgres',
            host: 'db.shop.internal',
            port: 5432,
            ssh: null,
          },
          {
            engine: 'mysql',
            file: null,
            user: 'readonly',
            host: 'analytics.internal',
            port: null,
            ssh: { hops: [hop] },
          },
          { engine: 'sqlite', file: '/data/shop.sqlite', host: null, user: null, port: null, ssh: null },
        ][i] ?? {},
    );
    await settle();
    const where = (id: string) => byTestId(`home.card.connection.${id}.where`)?.textContent?.trim();
    expect(where('c00')).toBe('postgres@db.shop.internal:5432');
    expect(where('c01')).toBe('readonly@analytics.internal via bastion');
    expect(where('c02')).toBe('/data/shop.sqlite');
    expect(byTestId('home.card.connection.c00.engine')?.textContent?.trim()).toBe('PG');
    expect(byTestId('home.card.connection.c01.engine')?.textContent?.trim()).toBe('MY');
  });

  it('says how long ago each was opened, and nothing for one never opened', async () => {
    app = await mountConnections();
    // Twelve and a half minutes, so the few milliseconds since Home took the time don't make it 11.
    seed(app, 2, (i) => (i === 0 ? { lastUsedAt: new Date(Date.now() - 12.5 * 60_000).toISOString() } : {}));
    await settle();
    expect(byTestId('home.card.connection.c00.opened')?.textContent?.trim()).toBe('12m');
    expect(byTestId('home.card.connection.c01.opened')?.textContent?.trim() ?? '').toBe('');
  });

  it("selects the window's connection with the bar and ring", async () => {
    app = await mountConnections();
    await app.shell.commands.execute('connections.open', { connectionId: localSqlite });
    await app.shell.commands.execute('shell.home');
    await settle();
    const row = await waitFor(`home.card.connection.${localSqlite}`);
    expect(row.getAttribute('aria-current')).toBe('true');
    expect(row.className).toContain('bg-accent-soft');
    expect(byTestId(`home.card.connection.${stagingShop}`)?.getAttribute('aria-current')).toBeNull();
  });

  it('shows Connecting… with a spinner on the row being opened', async () => {
    app = await mountConnections();
    await waitFor(`home.card.connection.${stagingShop}`);
    const ui = useConnectionsUiStore();
    ui.opening = {
      connectionId: stagingShop,
      attempt: 1,
      name: 'staging',
      state: 'connecting',
      detail: null,
      error: null,
    };
    await settle();
    const connecting = byTestId(`home.card.connection.${stagingShop}.connecting`);
    expect(connecting?.textContent?.trim()).toBe('Connecting…');
    expect(byTestId(`home.card.connection.${stagingShop}.opened`)).toBeNull();
    expect(byTestId(`home.card.connection.${localSqlite}.connecting`)).toBeNull();
    ui.opening = { ...ui.opening, state: 'error' };
    await settle();
    expect(byTestId(`home.card.connection.${stagingShop}.connecting`)).toBeNull();
  });

  it('puts recently opened connections first, newest first, then the rest by name', async () => {
    app = await mountConnections();
    seed(
      app,
      4,
      (i) =>
        [
          { name: 'delta' },
          { name: 'alpha' },
          { name: 'old', lastUsedAt: '2026-01-01T00:00:00.000Z' },
          { name: 'new', lastUsedAt: '2026-10-01T00:00:00.000Z' },
        ][i] ?? {},
    );
    await settle();
    expect(cardIds()).toEqual(['c03', 'c02', 'c01', 'c00']);
  });

  it('shows twelve, then Show all N in the header; long names and targets keep their full text in a tooltip', async () => {
    // Review Focus 5.
    app = await mountConnections();
    const long = `a-very-long-connection-name-${'x'.repeat(80)}`;
    seed(app, 40, (i) => (i === 0 ? { name: long, lastUsedAt: '2026-10-01T00:00:00.000Z' } : {}));
    await settle();
    expect(cardIds()).toHaveLength(12);
    const more = byTestId('home.link.databases');
    expect(more?.textContent?.trim()).toBe('Show all 40');
    expect(byTestId('home.card.connection.c00')?.querySelector(`[title="${long}"]`)).not.toBeNull();
    more?.click();
    await settle();
    expect(cardIds()).toHaveLength(40);
    expect(byTestId('home.link.databases')?.textContent?.trim()).toBe('Show fewer');
    byTestId('home.link.databases')?.click();
    await settle();
    expect(cardIds()).toHaveLength(12);
  });

  it('has no Show all with twelve or fewer', async () => {
    app = await mountConnections();
    seed(app, 12);
    await settle();
    expect(byTestId('home.link.databases')).toBeNull();
  });

  it('opens a connection from its card and leaves Home', async () => {
    app = await mountConnections();
    (await waitFor(`home.card.connection.${localSqlite}`)).click();
    const current = app;
    for (let i = 0; i < 100 && current.shell.workspace.activeConnectionId !== localSqlite; i++)
      await settle(10);
    await settle();
    expect(app.shell.workspace.activeConnectionId).toBe(localSqlite);
    expect(app.shell.workspace.home).toBe(false);
  });

  it('stays on Home when the connection fails to open', async () => {
    app = await mountConnections();
    overrideCore(app, {
      'connections.open': () => {
        throw suiteError('AUTH_FAILED', 'password authentication failed');
      },
    });
    (await waitFor(`home.card.connection.${stagingShop}`)).click();
    await waitFor('connections.opening.error', 5000);
    expect(app.shell.workspace.home).toBe(true);
  });

  it("leaves Home for the window's own connection, opened again from its card", async () => {
    // Review Focus 1 (card half): the active connection doesn't change, so only the card can leave Home.
    app = await mountConnections();
    await app.shell.commands.execute('connections.open', { connectionId: localSqlite });
    await app.shell.commands.execute('shell.home');
    await settle();
    expect(app.shell.workspace.home).toBe(true);
    (await waitFor(`home.card.connection.${localSqlite}`)).click();
    const current = app;
    for (let i = 0; i < 100 && current.shell.workspace.home; i++) await settle(10);
    expect(app.shell.workspace.home).toBe(false);
  });

  it('opens the connection form from New connection', async () => {
    app = await mountConnections();
    (await waitFor('home.action.newConnection')).click();
    await settle();
    expect(useConnectionsUiStore().form).toEqual({ connectionId: null, groupId: null });
  });

  it("opens the connection form from the first run's New connection", async () => {
    app = await mountConnections({ scenario: 'empty' });
    (await waitFor('home.empty.action.connect')).click();
    await settle();
    expect(useConnectionsUiStore().form).toEqual({ connectionId: null, groupId: null });
  });

  it('leaves Home empty with nothing saved', async () => {
    app = await mountConnections({ scenario: 'empty' });
    expect(await waitFor('home.empty')).not.toBeNull();
    expect(byTestId('home.section.databases')).toBeNull();
  });

  it("leaves Home when the window's own connection is opened from elsewhere, but not when the app reopens it", async () => {
    // Review Focus 1: Open Anything, the palette's "connect", a link or the Project overview open it again.
    app = await mountConnections();
    await app.shell.commands.execute('connections.open', { connectionId: localSqlite });
    await app.shell.commands.execute('shell.home');
    await app.shell.commands.execute('connections.open', { connectionId: localSqlite, background: true });
    expect(app.shell.workspace.home).toBe(true);
    await app.shell.commands.execute('connections.open', { connectionId: localSqlite });
    expect(app.shell.workspace.home).toBe(false);
  });
});
