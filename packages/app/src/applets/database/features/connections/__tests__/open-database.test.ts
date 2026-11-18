import { PROJECT_IDS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { useWorkspaceStore } from '#app/shell/stores/workspace';
import { CONNECTION_IDS, mountConnections, settle, watchRequests, type TestApp } from './helpers';

// Local sites design §9.4 and plan §3.6 (WP 13.14): `database.openConnection` opens a connection, and with
// `payload.database` (a branch site's database) sets the tab set's database before the explorer follows it, so the
// explorer's own switch (sessions.configure → useDatabase, which quotes the name) applies it. No SQL is built from the
// name here.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const { stagingShop } = CONNECTION_IDS;

const opened = (requests: { method: string; params: unknown }[]) =>
  requests.filter((r) => r.method === 'connections.open').map((r) => (r.params as { id: string }).id);

const tabSetOf = (connectionId: string) =>
  useWorkspaceStore().connections.find((set) => set.connectionId === connectionId);

describe('database.openConnection, a hand-off', () => {
  it('opens the target on the database the payload names', async () => {
    app = await mountConnections({ scenario: 'projects' });
    const requests = watchRequests(app);
    await app.shell.commands.execute('database.openConnection', {
      targetId: stagingShop,
      payload: { database: 'shop_feature_x' },
    });
    await settle();
    expect(opened(requests)).toEqual([stagingShop]);
    expect(useWorkspaceStore().activeConnectionId).toBe(stagingShop);
    expect(tabSetOf(stagingShop)).toMatchObject({ database: 'shop_feature_x', schema: null });
    // The name goes nowhere but the tab set: the explorer's switch configures the session with it.
    expect(requests.map((r) => r.method)).not.toContain('query.execute');
  });

  it('opens it on its default database without one', async () => {
    app = await mountConnections({ scenario: 'projects' });
    await app.shell.commands.execute('database.openConnection', { targetId: stagingShop, payload: {} });
    await settle();
    expect(tabSetOf(stagingShop)).toMatchObject({ database: null });
  });

  it("opens the environment's linked connection when a link names no target", async () => {
    app = await mountConnections({ scenario: 'projects' });
    const requests = watchRequests(app);
    await app.shell.commands.execute('database.openConnection', {
      projectId: PROJECT_IDS.shop,
      environmentKey: 'staging',
      payload: { database: 'shop_archive' },
    });
    await settle();
    expect(opened(requests)).toEqual([stagingShop]);
    expect(tabSetOf(stagingShop)).toMatchObject({ database: 'shop_archive' });
  });

  it('refuses arguments the strict envelope doesn’t allow, and opens nothing', async () => {
    app = await mountConnections({ scenario: 'projects' });
    const requests = watchRequests(app);
    const run = (args: unknown) => app!.shell.commands.execute('database.openConnection', args);
    await expect(
      run({ targetId: stagingShop, payload: { database: 'shop', sql: 'DROP' } }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(
      run({ targetId: stagingShop, connectionId: stagingShop, payload: {} }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(run({ targetId: stagingShop, payload: { database: 'shop\nx' } })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await settle();
    expect(opened(requests)).toEqual([]);
  });

  it('describes itself for the link sheet, and leaves the Project overview its Connect', async () => {
    app = await mountConnections({ scenario: 'projects' });
    const command = app.shell.registry.commands.get('database.openConnection');
    expect(command?.palette).toBe(false);
    const t = (key: string, params?: Record<string, unknown>) => `${key} ${JSON.stringify(params ?? {})}`;
    expect(command?.handoff?.describe?.({ database: 'shop_feature_x' }, t)).toBe(
      'connections.handoff.openDatabase {"database":"shop_feature_x"}',
    );
    expect(command?.handoff?.describe?.({}, t)).toBe('connections.handoff.open {}');
    // database.openEnvironmentConnection is the overview's Connect for a linked connection: one is enough.
    expect(
      app.shell.commands.handoffsFor({ applet: 'database', kind: 'connection' }).map((c) => c.id),
    ).toEqual(['database.openEnvironmentConnection']);
  });
});
