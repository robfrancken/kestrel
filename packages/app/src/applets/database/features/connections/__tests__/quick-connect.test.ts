import { suiteError } from '@suite/contracts';
import { getActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  click,
  CONNECTION_IDS,
  mountConnections,
  overrideCore,
  settle,
  type,
  waitFor,
  watchRequests,
  type TestApp,
} from './helpers';

// WP 1.11 scope item 7: quick connect from a URL or a SQLite file path. Hunt 5, F15: a new file is saved only once it
// opens, a failure shows as a toast, and in the desktop app a typed path is chosen again in main's open dialog.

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

  it("saves nothing for a new file that doesn't open, and says why in a toast", async () => {
    app = await mountConnections();
    const toast = vi.spyOn(app.shell.toasts, 'show');
    const requests = watchRequests(app, ['connections.test']);
    await app.shell.commands.execute('connections.quickConnect', { url: '/data/new.sqlite' });
    await settle(20);
    expect(requests.map((r) => r.method)).toContain('connections.test');
    expect(requests.map((r) => r.method)).not.toContain('connections.save');
    expect(app.mock.state.connections.size).toBe(4);
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'error', title: "Couldn't quick connect" }),
    );
    expect(app.shell.workspace.activeConnectionId).toBeNull();
  });

  it('says which step failed when a new file opens but fails its test', async () => {
    app = await mountConnections();
    const toast = vi.spyOn(app.shell.toasts, 'show');
    overrideCore(app, {
      'connections.test': () => ({
        ok: false,
        serverVersion: null,
        steps: [
          {
            step: 'ready',
            status: 'error',
            durationMs: 2,
            error: suiteError('QUERY_ERROR', 'file is not a database'),
          },
        ],
      }),
    });
    await app.shell.commands.execute('connections.quickConnect', { url: '/data/notes.txt.sqlite' });
    await settle(20);
    expect(app.mock.state.connections.size).toBe(4);
    expect(toast.mock.calls.at(-1)?.[0]).toMatchObject({ kind: 'error', title: "Couldn't quick connect" });
    expect(toast.mock.calls.at(-1)?.[0].reason).toContain('file is not a database');
  });

  it('in the desktop app, opens a typed path once it is chosen in the open dialog', async () => {
    app = await mountConnections();
    Object.assign(app.shell.platform, { isElectron: true });
    const openFile = vi.spyOn(app.shell.platform, 'openFile').mockResolvedValue(['/data/chosen.sqlite']);
    void app.shell.commands.execute('connections.quickConnect');
    await type(await waitFor('shell.dialog.input'), '/data/typed.sqlite');
    await click('shell.dialog.confirm');
    await until(() => app?.shell.workspace.activeConnectionId !== null);
    expect(openFile).toHaveBeenCalledWith({ grant: 'database' });
    const files = [...app.mock.state.connections.values()].map((c) => c.file);
    expect(files).toContain('/data/chosen.sqlite');
    expect(files).not.toContain('/data/typed.sqlite');
  });

  it('in the desktop app, saves nothing when the open dialog is cancelled', async () => {
    app = await mountConnections();
    Object.assign(app.shell.platform, { isElectron: true });
    const openFile = vi.spyOn(app.shell.platform, 'openFile').mockResolvedValue(null);
    void app.shell.commands.execute('connections.quickConnect');
    await type(await waitFor('shell.dialog.input'), '/data/typed.sqlite');
    await click('shell.dialog.confirm');
    await until(() => openFile.mock.calls.length > 0);
    await settle(20);
    expect(app.mock.state.connections.size).toBe(4);
    expect(app.shell.workspace.activeConnectionId).toBeNull();
  });

  // Hunt 5, design call 14: Browse… picks the file in main's open dialog, so it isn't chosen a second time.
  it('in the desktop app, Browse… opens the file it picks, with one open dialog', async () => {
    app = await mountConnections();
    Object.assign(app.shell.platform, { isElectron: true });
    const openFile = vi.spyOn(app.shell.platform, 'openFile').mockResolvedValue(['/data/browsed.sqlite']);
    void app.shell.commands.execute('connections.quickConnect');
    expect((await waitFor('shell.dialog.pick')).textContent?.trim()).toBe('Browse…');
    await click('shell.dialog.pick');
    await until(() => app?.shell.workspace.activeConnectionId !== null);
    expect(openFile).toHaveBeenCalledTimes(1);
    expect(openFile).toHaveBeenCalledWith({ grant: 'database' });
    const created = [...app.mock.state.connections.values()].find((c) => c.file === '/data/browsed.sqlite');
    expect(app.shell.workspace.activeConnectionId).toBe(created?.id);
  });

  it('offers no Browse… where there is no open dialog (the browser)', async () => {
    app = await mountConnections();
    void app.shell.commands.execute('connections.quickConnect');
    await waitFor('shell.dialog.input');
    expect(byTestId('shell.dialog.pick')).toBeNull();
    await click('shell.dialog.cancel');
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
