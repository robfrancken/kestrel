import { getActivePinia } from 'pinia';
import { afterEach, describe, expect, it } from 'vitest';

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

// WP 1.11 scope item 7: quick connect from a URL or a SQLite file path.

let app: TestApp | null = null;

async function until(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out');
    await settle(10);
  }
}
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('connections.quickConnect', () => {
  it('opens the form with an unsaved draft, and connects only after confirmation', async () => {
    app = await mountConnections();
    await app.shell.commands.execute('connections.quickConnect', {
      url: 'postgresql://u:p4ss@db.example.com:6543/app',
    });
    await waitFor('connections.form.body');
    await settle(20);
    expect(app.mock.state.connections.size).toBe(4);
    expect((byTestId('connections.form.field.host') as HTMLInputElement).value).toBe('db.example.com');
    expect((byTestId('connections.form.secret.dbPassword') as HTMLInputElement).placeholder).toContain(
      'Entered',
    );
    expect(JSON.stringify(getActivePinia()?.state.value)).not.toContain('p4ss');
    await click('connections.form.saveAndConnect');
    await settle(50);
    expect(app.mock.state.connections.size).toBe(5);
    const saved = [...app.mock.state.connections.values()].find((c) => c.host === 'db.example.com');
    expect(saved?.storedSecrets).toEqual(['dbPassword']);
    expect(app.shell.workspace.activeConnectionId).toBe(saved?.id);
  });

  it('opens a saved SQLite connection for a file path', async () => {
    app = await mountConnections();
    await app.shell.commands.execute('connections.quickConnect', { url: '~/Projects/shop/local.sqlite' });
    expect(app.shell.workspace.activeConnectionId).toBe(CONNECTION_IDS.localSqlite);
    expect(app.mock.state.connections.size).toBe(4);
  });

  it('creates and opens a connection for a new SQLite file (opening a local file is the confirmation)', async () => {
    app = await mountConnections();
    await app.shell.commands.execute('connections.quickConnect', { url: '/data/new.sqlite' });
    const created = [...app.mock.state.connections.values()].find((c) => c.file === '/data/new.sqlite');
    expect(created).toMatchObject({ engine: 'sqlite', name: 'new.sqlite' });
    expect(app.shell.workspace.activeConnectionId).toBe(created?.id);
  });

  it('asks for the URL when run from the palette without one', async () => {
    app = await mountConnections();
    void app.shell.commands.execute('connections.quickConnect');
    await type(await waitFor('shell.dialog.input'), '~/Projects/shop/local.sqlite');
    await click('shell.dialog.confirm');
    await until(() => app?.shell.workspace.activeConnectionId === CONNECTION_IDS.localSqlite);
  });

  it('explains a URL it cannot read', async () => {
    app = await mountConnections();
    await app.shell.commands.execute('connections.quickConnect', { url: 'ftp://nope' });
    await settle(20);
    expect(document.body.textContent).toContain('ftp://');
    expect(byTestId('connections.form')).toBeNull();
  });
});
