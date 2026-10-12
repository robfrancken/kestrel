import { afterEach, describe, expect, it } from 'vitest';

import { memoryStorage, mountTestApp } from '../../../../../shell/__tests__/harness';
import feature from '../feature';
import catalog from '../locales/en.json';
import { byTestId, click, CONNECTION_IDS, settle, type, waitFor, type TestApp } from './helpers';

// C2 gap 1 (CONN-8): "Open in new window" loads the renderer with `?connectionId=`; the new window opens that
// connection, prompts included, instead of showing its welcome view.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  window.history.replaceState(null, '', '/');
});

const { devMaria, localSqlite } = CONNECTION_IDS;

async function until(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out');
    await settle(10);
  }
}

const mount = (storage = memoryStorage()): Promise<TestApp> =>
  mountTestApp({ storage, features: [{ applet: 'database', feature }], catalogs: [catalog] });

describe('a window opened for a connection', () => {
  it('opens the connection named in the URL', async () => {
    window.history.replaceState(null, '', `/?connectionId=${localSqlite}`);
    app = await mount();
    const current = app;
    await until(() => current.shell.workspace.activeConnectionId === localSqlite);
    expect(current.shell.connections.infos[localSqlite]).toMatchObject({ engine: 'sqlite' });
    await settle();
    expect(byTestId('connections.welcome')).toBeNull();
  });

  it('asks for what the connection needs before opening it', async () => {
    window.history.replaceState(null, '', `/?connectionId=${devMaria}`);
    app = await mount();
    await waitFor('connections.prompt.secret', 5000);
    await type(byTestId('connections.prompt.secret.input'), 'pw');
    await click('connections.prompt.secret.submit');
    const current = app;
    await until(() => current.shell.workspace.activeConnectionId === devMaria);
  });

  it('a reloaded window keeps the connection it switched to', async () => {
    const storage = memoryStorage();
    window.history.replaceState(null, '', `/?connectionId=${localSqlite}`);
    app = await mount(storage);
    const first = app;
    await until(() => first.shell.workspace.activeConnectionId === localSqlite);
    await first.shell.commands.execute('connections.open', { connectionId: CONNECTION_IDS.stagingShop });
    await settle(650);
    first.unmount();

    app = await mount(storage);
    const reloaded = app;
    await until(() => reloaded.shell.connections.infos[CONNECTION_IDS.stagingShop] !== undefined);
    await settle(50);
    expect(reloaded.shell.workspace.activeConnectionId).toBe(CONNECTION_IDS.stagingShop);
  });
});
