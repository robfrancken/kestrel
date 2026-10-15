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

// Home's Databases section (home design §3 item 2): saved connections as cards, recently opened first, up to twelve.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const { localSqlite, stagingShop } = CONNECTION_IDS;

const cardIds = (): string[] =>
  [...document.querySelectorAll('[data-testid^="home.card.connection."]')].map(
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
  it('shows each connection with its engine, name, target and environment pill', async () => {
    app = await mountConnections();
    const card = await waitFor(`home.card.connection.${localSqlite}`);
    const config = app.shell.connections.byId(localSqlite);
    expect(card.textContent).toContain(config?.name);
    expect(card.querySelector('svg')).not.toBeNull();
    expect(
      card.querySelector(`[data-testid="shared.environmentBadge.${config?.environment}"]`),
    ).not.toBeNull();
    expect(byTestId('home.section.databases')?.querySelector('h2')?.textContent?.trim()).toBe('Databases');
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

  it('shows twelve, then Show all; long names and targets keep their full text in a tooltip', async () => {
    // Review Focus 5.
    app = await mountConnections();
    const long = `a-very-long-connection-name-${'x'.repeat(80)}`;
    seed(app, 40, (i) => (i === 0 ? { name: long, lastUsedAt: '2026-10-01T00:00:00.000Z' } : {}));
    await settle();
    expect(cardIds()).toHaveLength(12);
    const more = byTestId('home.action.databases.showAll');
    expect(more?.textContent).toContain('40');
    expect(byTestId('home.card.connection.c00')?.querySelector(`[title="${long}"]`)).not.toBeNull();
    more?.click();
    await settle();
    expect(cardIds()).toHaveLength(40);
    byTestId('home.action.databases.showAll')?.click();
    await settle();
    expect(cardIds()).toHaveLength(12);
  });

  it('has no Show all with twelve or fewer', async () => {
    app = await mountConnections();
    seed(app, 12);
    await settle();
    expect(byTestId('home.action.databases.showAll')).toBeNull();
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
    (await waitFor('home.action.databases')).click();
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
