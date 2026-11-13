import { PROJECT_IDS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { useConnectionsUiStore } from '../stores/ui';
import { CONNECTION_IDS, mountConnections, settle, waitFor, type TestApp } from './helpers';

// Home's row for the database applet (UI design pass §3, board Home), and the welcome's Add a database.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const { localSqlite } = CONNECTION_IDS;

/** The row's sentence, once the Projects' links have loaded. */
async function stateOf(current: TestApp): Promise<string | null> {
  for (let i = 0; i < 100; i++) {
    const state = current.shell.home.tools.get('database')?.state() ?? null;
    if (state) return state.text;
    await settle(10);
  }
  return null;
}

describe("Home's database row", () => {
  it("says how many saved databases the window's Project links", async () => {
    app = await mountConnections({ scenario: 'projects', settings: { 'labs.projects': true } });
    app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.shop, environmentKey: 'local' });
    expect(await stateOf(app)).toBe('3 databases');
    expect(app.shell.home.tools.get('database')?.stat?.()).toEqual({ value: 3, label: 'Databases' });
  });

  it('says nothing of its own without a Project', async () => {
    app = await mountConnections({ scenario: 'projects', settings: { 'labs.projects': true } });
    await settle();
    expect(app.shell.home.tools.get('database')?.state()).toBeNull();
    expect(app.shell.home.tools.get('database')?.stat?.()).toBeNull();
  });

  it("opens the connection form from the welcome's Add a database", async () => {
    app = await mountConnections({ scenario: 'empty' });
    (await waitFor('home.empty.action.connect')).click();
    await settle();
    expect(useConnectionsUiStore().form).toEqual({ connectionId: null, groupId: null });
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
