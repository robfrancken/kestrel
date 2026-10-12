import { afterEach, describe, expect, it } from 'vitest';

import {
  click,
  CONNECTION_IDS,
  GROUP_IDS,
  mountConnections,
  overrideCore,
  settle,
  type,
  waitFor,
  type TestApp,
} from './helpers';

// C2 gap 10 (APP-4): duplicate, delete, move to group, new group and the connections file export and import are
// commands, so they're in the palette and can be bound. Without a connection id they act on the active connection.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const { prodEu, devMaria } = CONNECTION_IDS;
const IDS = [
  'connections.duplicate',
  'connections.delete',
  'connections.moveToGroup',
  'connections.newGroup',
  'connections.exportFile',
  'connections.importFile',
];

describe('connection commands', () => {
  it('are registered for the palette', async () => {
    app = await mountConnections();
    for (const id of IDS) {
      const command = app.shell.registry.commands.get(id);
      expect(command, id).toBeDefined();
      expect(command?.palette ?? true, id).toBe(true);
    }
    const needsConnection = app.shell.registry.commands.get('connections.duplicate');
    expect(needsConnection?.when?.({ ...app.shell.context.view, 'connection.id': null })).toBe(false);
  });

  it('duplicates a connection', async () => {
    app = await mountConnections();
    await app.shell.commands.execute('connections.duplicate', { connectionId: prodEu });
    expect([...app.mock.state.connections.values()].some((c) => c.name === 'prod-eu copy')).toBe(true);
  });

  it('deletes a connection after confirmation', async () => {
    app = await mountConnections();
    const done = app.shell.commands.execute('connections.delete', { connectionId: devMaria });
    expect((await waitFor('shell.dialog')).textContent).toContain('dev-maria');
    await click('shell.dialog.confirm');
    await done;
    expect(app.mock.state.connections.has(devMaria)).toBe(false);
  });

  it('moves a connection into the group it is given, or the one named in a prompt', async () => {
    app = await mountConnections();
    await app.shell.commands.execute('connections.moveToGroup', {
      connectionId: devMaria,
      groupId: GROUP_IDS.local,
    });
    await settle();
    expect(app.mock.state.connections.get(devMaria)?.groupId).toBe(GROUP_IDS.local);

    const done = app.shell.commands.execute('connections.moveToGroup', { connectionId: devMaria });
    await type(await waitFor('shell.dialog.input'), 'shop');
    await click('shell.dialog.confirm');
    await done;
    await settle();
    expect(app.mock.state.connections.get(devMaria)?.groupId).toBe(GROUP_IDS.shop);
  });

  it('creates a group', async () => {
    app = await mountConnections();
    const done = app.shell.commands.execute('connections.newGroup');
    await type(await waitFor('shell.dialog.input'), 'Analytics');
    await click('shell.dialog.confirm');
    await done;
    expect([...app.mock.state.groups.values()].some((g) => g.name === 'Analytics')).toBe(true);
  });

  it('exports every connection, or the ones given, and imports a file', async () => {
    app = await mountConnections();
    const exported: unknown[] = [];
    const imported: unknown[] = [];
    overrideCore(app, {
      'connections.exportFile': (params) => {
        exported.push(params);
        return { count: 1 };
      },
      'connections.importFile': (params) => {
        imported.push(params);
        return { imported: [], skipped: [] };
      },
    });
    const all = app.shell.commands.execute('connections.exportFile');
    await type(await waitFor('shell.dialog.input'), '/tmp/all.json');
    await click('shell.dialog.confirm');
    await all;
    const one = app.shell.commands.execute('connections.exportFile', { ids: [prodEu] });
    await type(await waitFor('shell.dialog.input'), '/tmp/one.json');
    await click('shell.dialog.confirm');
    await one;
    expect((exported[0] as { ids: string[] }).ids).toHaveLength(app.mock.state.connections.size);
    expect(exported).toEqual([
      {
        ids: expect.arrayContaining([...app.mock.state.connections.keys()]) as string[],
        filePath: '/tmp/all.json',
      },
      { ids: [prodEu], filePath: '/tmp/one.json' },
    ]);
    const done = app.shell.commands.execute('connections.importFile');
    await type(await waitFor('shell.dialog.input'), '/tmp/in.json');
    await click('shell.dialog.confirm');
    await done;
    expect(imported).toEqual([{ filePath: '/tmp/in.json' }]);
  });
});
