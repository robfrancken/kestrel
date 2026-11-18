import { afterEach, describe, expect, it } from 'vitest';

import { memoryStorage, mountTestApp } from '#app/shell/__tests__/harness';
import feature from '../feature';
import catalog from '../locales/en.json';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  mountConnections,
  settle,
  type,
  waitFor,
  type TestApp,
} from './helpers';

// C2 gap 2 (APP-2, APP-9, spec 01 §9): a window whose connection the core lost (an app restart, a core restart)
// reopens it when it's next used, prompts included, instead of failing every call with "not open".

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const { devMaria, localSqlite } = CONNECTION_IDS;

async function until(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out');
    await settle(10);
  }
}

const open = (id: string): Promise<unknown> =>
  app?.shell.commands.execute('connections.open', { connectionId: id }) ?? Promise.resolve();

/** Drops the window's transport, as when the core process restarts; the mock closes what the window held. */
async function restartCore(current: TestApp): Promise<void> {
  current.transport().close();
  await until(() => current.shell.core.status.value === 'ready');
}

/** Opens devMaria, answering its password prompt without remembering it. */
async function openDevMaria(): Promise<void> {
  const done = open(devMaria);
  await waitFor('connections.prompt.secret', 5000);
  await type(byTestId('connections.prompt.secret.input'), 'pw');
  await click('connections.prompt.secret.submit');
  await done;
}

describe('reopening a connection the core lost', () => {
  it('a restored window reopens its connection and its calls succeed', async () => {
    const storage = memoryStorage();
    app = await mountConnections({ storage });
    await open(localSqlite);
    expect(app.shell.workspace.activeConnectionId).toBe(localSqlite);
    await settle(650);
    app.unmount();

    app = await mountTestApp({ storage, features: [{ applet: 'database', feature }], catalogs: [catalog] });
    const restored = app;
    expect(restored.shell.workspace.activeConnectionId).toBe(localSqlite);
    // It opens on Home; the reopen waits for the database applet (the test below).
    await restored.shell.commands.execute('app.switchApplet', { appletId: 'database' });
    await until(() => restored.shell.connections.infos[localSqlite] !== undefined);
    expect(restored.mock.state.open.get(localSqlite)?.state).toBe('ready');
    await expect(
      restored.shell.core.client.schema.databases({ connectionId: localSqlite }),
    ).resolves.toContain('main');
    expect(byTestId('connections.welcome')).toBeNull();
  });

  // UI hunt 4, the maintainer's call: a restored window opens on Home (home design H4), and its connection's prompts
  // wait until the database applet is on screen instead of showing over Home. The core cancels a prompt nobody answers
  // within PROMPT_TIMEOUT_MS, so the reopen itself waits: a prompt asked behind Home could be dropped.
  it('a restored window behind Home reopens its connection, and asks its prompts, once the database applet is shown', async () => {
    const storage = memoryStorage();
    app = await mountConnections({ storage });
    await openDevMaria();
    await settle(650);
    app.unmount();

    app = await mountTestApp({ storage, features: [{ applet: 'database', feature }], catalogs: [catalog] });
    const restored = app;
    expect(restored.shell.workspace.home).toBe(true);
    expect(restored.shell.workspace.activeConnectionId).toBe(devMaria);
    await settle(300);
    expect(byTestId('connections.prompt.secret')).toBeNull();
    expect(restored.mock.state.open.get(devMaria)?.state).not.toBe('ready');

    await restored.shell.commands.execute('app.switchApplet', { appletId: 'database' });
    await waitFor('connections.prompt.secret', 5000);
    await type(byTestId('connections.prompt.secret.input'), 'pw');
    await click('connections.prompt.secret.submit');
    await until(() => restored.shell.connections.infos[devMaria] !== undefined);
    expect(restored.mock.state.open.get(devMaria)?.state).toBe('ready');
    expect(restored.shell.workspace.activeConnectionId).toBe(devMaria);
  });

  // A restored tab loads behind Home, and its first call on the lost connection asks for the reopen: that waits for the
  // database applet too, and the call goes through once the prompts are answered there.
  it('a call made behind Home waits for the database applet before its reopen asks anything', async () => {
    const storage = memoryStorage();
    app = await mountConnections({ storage });
    await openDevMaria();
    await settle(650);
    app.unmount();

    app = await mountTestApp({ storage, features: [{ applet: 'database', feature }], catalogs: [catalog] });
    const restored = app;
    expect(restored.shell.workspace.home).toBe(true);
    const call = restored.shell.core.client.schema.databases({ connectionId: devMaria });
    await settle(300);
    expect(byTestId('connections.prompt.secret')).toBeNull();
    expect(restored.shell.workspace.home).toBe(true);

    await restored.shell.commands.execute('app.switchApplet', { appletId: 'database' });
    await waitFor('connections.prompt.secret', 5000);
    await type(byTestId('connections.prompt.secret.input'), 'pw');
    await click('connections.prompt.secret.submit');
    await expect(call).resolves.toContain('shop_dev');
    expect(byTestId('connections.prompt.secret')).toBeNull();
  });

  it('after a core restart the next call reopens the connection and succeeds', async () => {
    app = await mountConnections();
    await open(localSqlite);
    await restartCore(app);
    expect(app.mock.state.open.get(localSqlite)?.state).not.toBe('ready');
    await expect(app.shell.core.client.schema.databases({ connectionId: localSqlite })).resolves.toContain(
      'main',
    );
    expect(app.mock.state.open.get(localSqlite)?.state).toBe('ready');
    expect(app.shell.workspace.activeConnectionId).toBe(localSqlite);
  });

  it('asks for the password once, however many calls need the connection', async () => {
    app = await mountConnections();
    await openDevMaria();
    await restartCore(app);
    const core = app.shell.core.client;
    const calls = [1, 2, 3].map(() => core.schema.databases({ connectionId: devMaria }));
    await waitFor('connections.prompt.secret', 5000);
    await type(byTestId('connections.prompt.secret.input'), 'pw');
    await click('connections.prompt.secret.submit');
    await expect(Promise.all(calls)).resolves.toHaveLength(3);
    expect(byTestId('connections.prompt.secret')).toBeNull();
    expect(app.shell.workspace.activeConnectionId).toBe(devMaria);
  });

  it('a cancelled prompt returns the window to its welcome view with a clear message', async () => {
    app = await mountConnections();
    await openDevMaria();
    await restartCore(app);
    const core = app.shell.core.client;
    const calls = [1, 2].map(() =>
      core.schema.databases({ connectionId: devMaria }).catch((error: unknown) => error),
    );
    await waitFor('connections.prompt.secret', 5000);
    await click('connections.prompt.secret.cancel');
    for (const failed of await Promise.all(calls)) expect(failed).toMatchObject({ code: 'PROMPT_CANCELLED' });
    expect(app.shell.workspace.activeConnectionId).toBeNull();
    await waitFor('connections.welcome');
    expect((await waitFor('connections.opening.error')).textContent).toContain('No password entered');
    // Nothing tries again behind the user's back.
    await settle(50);
    expect(byTestId('connections.prompt.secret')).toBeNull();
  });
});
