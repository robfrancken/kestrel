import { PROJECT_IDS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildMenuModel } from '#app/services/menu';
import { defineFeature } from '#app/shell/types';
import {
  click,
  CONNECTION_IDS,
  GROUP_IDS,
  mountConnections,
  overrideCore,
  settle,
  type,
  waitFor,
  watchRequests,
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

// Hunt 5, design question 12: with no connections, Export connections is off, saying why, in the File menu and the
// palette, instead of opening a save dialog for nothing.
describe('Export connections with none', () => {
  it('is off, with its reason, in the palette and the File menu', async () => {
    app = await mountConnections({ scenario: 'empty' });
    await settle();
    expect(app.shell.commands.enabled('connections.exportFile')).toBe(false);
    const off = app.shell.commands
      .unavailableCommands()
      .find((u) => u.command.id === 'connections.exportFile');
    expect(off?.reason).toBe('connections.whyNot.noConnectionsToExport');
    expect(app.shell.featureContext.i18n.t('connections.whyNot.noConnectionsToExport')).toBe(
      'No connections to export',
    );
    const { i18n } = app.shell.featureContext;
    const model = buildMenuModel({
      registry: app.shell.registry,
      commands: app.shell.commands,
      keymap: app.shell.keymap.value,
      context: app.shell.context.view,
      platform: 'darwin',
      t: (key, params) => i18n.t(key, params),
    });
    const item = model.menus
      .find((menu) => menu.id === 'app.file')
      ?.items.find((each) => each.type === 'command' && each.commandId === 'connections.exportFile');
    expect(item?.type === 'command' && item.enabled).toBe(false);
  });
});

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

  it('asks the desktop dialogs to grant the core the files it exports to and imports (ROB-99)', async () => {
    app = await mountConnections();
    overrideCore(app, {
      'connections.exportFile': () => ({ count: 1 }),
      'connections.importFile': () => ({ imported: [], skipped: [] }),
    });
    Object.assign(app.shell.platform, { isElectron: true });
    const saveFile = vi.spyOn(app.shell.platform, 'saveFile').mockResolvedValue('/tmp/all.json');
    const openFile = vi.spyOn(app.shell.platform, 'openFile').mockResolvedValue(['/tmp/in.json']);
    await app.shell.commands.execute('connections.exportFile');
    await app.shell.commands.execute('connections.importFile');
    expect(saveFile).toHaveBeenCalledWith(expect.objectContaining({ grant: true }));
    expect(openFile).toHaveBeenCalledWith(expect.objectContaining({ grant: 'import' }));
  });
});

describe('database.openEnvironmentConnection, a hand-off', () => {
  const lists: unknown[] = [];
  const openAnything = defineFeature({
    id: 'open-anything-probe',
    commands: [
      { id: 'openAnything.show', title: 'connections.category', run: (args) => void lists.push(args) },
    ],
  });
  const opened = (requests: { method: string; params: unknown }[]) =>
    requests.filter((r) => r.method === 'connections.open').map((r) => (r.params as { id: string }).id);

  it('opens the target, else the connection linked to the environment, else the connections list', async () => {
    lists.length = 0;
    app = await mountConnections({ scenario: 'projects', extra: [openAnything] });
    const requests = watchRequests(app);
    await app.shell.commands.execute('database.openEnvironmentConnection', {
      projectId: PROJECT_IDS.shop,
      environmentKey: 'production',
      targetId: CONNECTION_IDS.localSqlite,
      payload: {},
    });
    await settle();
    await app.shell.commands.execute('database.openEnvironmentConnection', {
      projectId: PROJECT_IDS.shop,
      environmentKey: 'staging',
      payload: {},
    });
    await settle();
    expect(opened(requests)).toEqual([CONNECTION_IDS.localSqlite, CONNECTION_IDS.stagingShop]);
    await app.shell.commands.execute('database.openEnvironmentConnection', { payload: {} });
    await settle();
    expect(lists).toEqual([{ query: '' }]);
    expect(opened(requests)).toHaveLength(2);
  });

  it('never picks one of several linked connections, nor guesses at none: the overview lets you choose', async () => {
    lists.length = 0;
    const overviews: unknown[] = [];
    const overview = defineFeature({
      id: 'overview-probe',
      commands: [
        {
          id: 'projects.showOverview',
          title: 'connections.category',
          run: (args) => void overviews.push(args),
        },
      ],
    });
    app = await mountConnections({ scenario: 'projects', extra: [openAnything, overview] });
    const requests = watchRequests(app);
    await app.shell.core.client.projects.link({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'staging',
      applet: 'database',
      kind: 'connection',
      targetId: devMaria,
    });
    await app.shell.commands.execute('database.openEnvironmentConnection', {
      projectId: PROJECT_IDS.shop,
      environmentKey: 'staging',
      payload: {},
    });
    const blog = await app.shell.core.client.projects.create({ rootPath: '/Users/dev/Code/blog' });
    await app.shell.commands.execute('database.openEnvironmentConnection', {
      projectId: blog.id,
      environmentKey: 'local',
      payload: {},
    });
    await settle();
    expect(opened(requests)).toEqual([]);
    expect(overviews).toEqual([
      { projectId: PROJECT_IDS.shop, environmentKey: 'staging' },
      { projectId: blog.id, environmentKey: 'local' },
    ]);
    expect(lists).toEqual([]);
  });
});
