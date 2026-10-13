import { afterEach, describe, expect, it } from 'vitest';

import { defineFeature } from '../../../../../shell/types';
import { byTestId, CONNECTION_IDS, mountConnections, settle, waitFor, type TestApp } from './helpers';

// C2 gap 8 (CONN-8): "Close connection" closes the window's connection, closes its tabs (each tab type asks about
// what it would lose) and returns the window to its welcome view.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const { localSqlite } = CONNECTION_IDS;

/** A tab type that refuses to close while `keep` is true, as pending edits would. */
let keep = false;
const asked: string[] = [];
const fixture = {
  applet: 'database',
  feature: defineFeature({
    id: 'close-fixture',
    tabTypes: [
      {
        type: 'close-fixture.tab',
        component: () => Promise.resolve({ render: () => null }),
        icon: { render: () => null },
        title: (tab) => tab.title,
        canClose: (tab) => {
          asked.push(tab.title);
          return !keep;
        },
      },
    ],
  }),
};

async function openWithTabs(): Promise<TestApp> {
  const current = await mountConnections({ extra: [fixture] });
  await current.shell.commands.execute('connections.open', { connectionId: localSqlite });
  for (const title of ['a', 'b'])
    current.shell.tabs.open({
      type: 'close-fixture.tab',
      title,
      connectionId: localSqlite,
      pinned: title === 'a',
      payload: {},
    });
  await settle();
  return current;
}

describe('connections.close', () => {
  afterEach(() => {
    keep = false;
    asked.length = 0;
  });

  it('closes the connection and its tabs and shows the welcome view', async () => {
    app = await openWithTabs();
    await app.shell.commands.execute('connections.close');
    await settle();
    expect(asked.sort()).toEqual(['a', 'b']);
    expect(app.shell.workspace.activeConnectionId).toBeNull();
    expect(app.shell.workspace.connections.find((c) => c.connectionId === localSqlite)?.tabs ?? []).toEqual(
      [],
    );
    expect(app.mock.state.open.get(localSqlite)?.state ?? 'closed').toBe('closed');
    expect(app.shell.connections.states[localSqlite]?.state).toBe('closed');
    expect(app.shell.connections.infos[localSqlite]).toBeUndefined();
    await waitFor('connections.welcome');
  });

  it('keeps the connection open when a tab refuses to close', async () => {
    app = await openWithTabs();
    keep = true;
    await app.shell.commands.execute('connections.close');
    await settle();
    expect(app.shell.workspace.activeConnectionId).toBe(localSqlite);
    expect(app.mock.state.open.get(localSqlite)?.state).toBe('ready');
    expect(byTestId('connections.welcome')).toBeNull();
  });

  it('is in the palette and the Connection menu only while a connection is open, and can be rebound', async () => {
    app = await mountConnections();
    const command = app.shell.registry.commands.get('connections.close');
    expect(command?.palette).not.toBe(false);
    expect(command?.when?.(app.shell.context.view)).toBe(false);
    expect(
      app.shell.registry.menus.some((m) => m.menu === 'app.connection' && m.command === 'connections.close'),
    ).toBe(true);
    await app.shell.commands.execute('connections.open', { connectionId: localSqlite });
    await settle();
    expect(command?.when?.(app.shell.context.view)).toBe(true);
    await app.shell.settings.set('keymap.overrides', { 'connections.close': { key: 'Mod+Shift+W' } });
    expect(app.shell.keymap.value.chordFor('connections.close')).not.toBeNull();
  });

  it("is in the connection context menu for the window's own connection", async () => {
    app = await mountConnections();
    const entry = app.shell.registry.menus.find(
      (m) => m.menu === 'connectionContext' && m.command === 'connections.close',
    );
    expect(entry).toBeDefined();
    const ctx = (target: string): never =>
      Object.assign(Object.create(app?.shell.context.view ?? null) as object, {
        target: { connectionId: target },
      }) as never;
    expect(entry?.when?.(ctx(localSqlite))).toBe(false);
    await app.shell.commands.execute('connections.open', { connectionId: localSqlite });
    await settle();
    expect(entry?.when?.(ctx(localSqlite))).toBe(true);
    expect(entry?.when?.(ctx(CONNECTION_IDS.devMaria))).toBe(false);
    expect(entry?.args?.(ctx(localSqlite))).toEqual({ connectionId: localSqlite });
  });
});
