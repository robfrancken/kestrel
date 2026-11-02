import type { ConnectionInfo, InstalledPlugin, PluginProgress } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  click,
  eventually,
  mountApp,
  overrideCore,
  showTab,
  text,
  textOf,
  type Mounted,
} from './helpers';

// The Drivers page's actions (WP 5.2 plan §3.5, §3.8, §3.9, PR 6; PLUG-4, PLUG-6, PLUG-7): install with the window id
// and a decline that isn't an error, confirms before uninstall, rollback and an update over open connections,
// progress to its end, and install from a file through main's dialog.

let mounted: Mounted | null = null;
afterEach(() => {
  mounted?.unmount();
  mounted = null;
  vi.restoreAllMocks();
});

const calls = (m: Mounted, method: string) => m.requests.filter((r) => r.method === method);

async function opened(): Promise<Mounted> {
  mounted = await mountApp();
  return mounted;
}

/** A connection of `engine` open in this window. */
function openConnection(m: Mounted, connectionId: string, engine: string): void {
  m.app.shell.connections.opened({ connectionId, engine } as ConnectionInfo);
}

const confirmSpy = (m: Mounted, answer: boolean) =>
  vi.spyOn(m.app.shell.featureContext.dialogs, 'confirm').mockResolvedValue(answer);

async function installedCsv(m: Mounted, change: Partial<InstalledPlugin>): Promise<void> {
  const real = await m.app.shell.core.client.plugins.installed({});
  overrideCore(m.app, {
    'plugins.installed': () => real.map((p) => (p.id === 'csv-files' ? { ...p, ...change } : p)),
  });
}

describe('install', () => {
  it('calls plugins.install with the window id', async () => {
    const m = await opened();
    await m.open();
    await showTab('available');
    await click('plugins.row.decline-me.install');
    expect(calls(m, 'plugins.install').at(-1)?.params).toEqual({
      id: 'decline-me',
      version: '0.1.0',
      windowId: m.app.shell.workspace.windowId,
    });
  });

  it('a declined trust prompt says {brand} won’t ask again until it restarts, and is no error', async () => {
    const m = await opened();
    const toast = vi.spyOn(m.app.shell.featureContext.toasts, 'show');
    await m.open();
    await showTab('available');
    await click('plugins.row.decline-me.install');
    await eventually(() => expect(byTestId('plugins.declined')).not.toBeNull());
    expect(textOf('plugins.declined')).toMatch(
      /^Installation cancelled\. .+ won't ask about this driver again until it restarts\.$/,
    );
    expect(textOf('plugins.declined')).not.toContain('{brand}');
    expect(toast).not.toHaveBeenCalled();
  });

  it('offers no Install for a driver installed and ready', async () => {
    const m = await opened();
    await m.open();
    await showTab('available');
    expect(byTestId('plugins.row.csv-files.install')).toBeNull();
    expect(byTestId('plugins.row.duck-tales.install')).not.toBeNull();
  });
});

describe('progress', () => {
  it('follows plugins.progress through the steps to done, and the row shows the new version', async () => {
    const m = await opened();
    await m.open();
    await click('plugins.row.csv-files.update');
    const [row] = await eventually2(() => {
      const found = document.querySelectorAll('[data-testid^="plugins.progress."][data-state]');
      expect(found.length).toBe(1);
      return [...found] as HTMLElement[];
    });
    const id = row!.dataset['testid']!;
    await eventually(() => expect(textOf(`${id}.state`)).toBe(text.progress.done), 5000);
    await eventually(() => expect(textOf('plugins.row.csv-files.version')).toContain('0.2.0'));
    expect(byTestId('plugins.row.csv-files.update')).toBeNull();
  });

  it('ends on failed with the problem’s words, or cancelled; Cancel shows only before `place`', async () => {
    const m = await opened();
    await m.open();
    const send = (report: Partial<PluginProgress>): void =>
      m.app.mock.state.events.broadcast('plugins.progress', {
        installId: 'i1',
        id: 'duck-tales',
        version: '0.0.9',
        step: 'download',
        state: 'running',
        received: 1_048_576,
        total: 2_097_152,
        problem: null,
        detail: null,
        ...report,
      });
    send({});
    await eventually(() => expect(byTestId('plugins.progress.i1.cancel')).not.toBeNull());
    expect(textOf('plugins.progress.i1')).toContain('Downloading');
    expect(textOf('plugins.progress.i1')).toContain('1 MB of 2 MB');
    await click('plugins.progress.i1.cancel');
    expect(calls(m, 'plugins.cancelInstall').at(-1)?.params).toEqual({ installId: 'i1' });
    send({ step: 'place' });
    await eventually(() => expect(byTestId('plugins.progress.i1.cancel')).toBeNull());
    send({ step: 'verify', state: 'failed', problem: 'checksumMismatch', detail: 'core detail' });
    await eventually(() =>
      expect(textOf('plugins.progress.i1.state')).toBe(
        "Failed: the download doesn't match the list's checksum",
      ),
    );
    send({ installId: 'i2', state: 'cancelled' });
    await eventually(() => expect(textOf('plugins.progress.i2.state')).toBe(text.progress.cancelled));
  });
});

describe('confirms', () => {
  it('a rollback always confirms, with no open connection too', async () => {
    const m = await opened();
    await installedCsv(m, { previousVersion: '0.0.5' });
    const confirm = confirmSpy(m, false);
    await m.open();
    await click('plugins.row.csv-files.rollback');
    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm.mock.calls[0]?.[0].title).toBe('Roll back CSV files to 0.0.5?');
    expect(calls(m, 'plugins.rollback')).toEqual([]);
    openConnection(m, 'c1', 'csv');
    confirm.mockResolvedValue(true);
    await click('plugins.row.csv-files.rollback');
    expect(confirm.mock.calls[1]?.[0].message).toMatch(/^1 open connection uses this driver\./);
    await eventually(() => expect(calls(m, 'plugins.rollback').at(-1)?.params).toEqual({ id: 'csv-files' }));
  });

  it('an update with open connections of its engines confirms, naming the count; with none it doesn’t', async () => {
    const m = await opened();
    const confirm = confirmSpy(m, false);
    await m.open();
    openConnection(m, 'c1', 'csv');
    openConnection(m, 'c2', 'csv');
    openConnection(m, 'c3', 'postgres');
    await click('plugins.row.csv-files.update');
    expect(confirm.mock.calls[0]?.[0].message).toMatch(/^2 open connections use this driver\./);
    expect(calls(m, 'plugins.install')).toEqual([]);
    m.app.shell.connections.closed('c1');
    m.app.shell.connections.closed('c2');
    await click('plugins.row.csv-files.update');
    expect(confirm).toHaveBeenCalledOnce();
    expect(calls(m, 'plugins.install')).toHaveLength(1);
  });

  it('uninstall confirms, naming the open connections, then uninstalls', async () => {
    const m = await opened();
    const confirm = confirmSpy(m, true);
    await m.open();
    openConnection(m, 'c1', 'csv');
    await click('plugins.row.csv-files.uninstall');
    expect(confirm.mock.calls[0]?.[0]).toMatchObject({
      title: 'Uninstall CSV files?',
      destructive: true,
    });
    expect(confirm.mock.calls[0]?.[0].message).toMatch(
      /^1 open connection uses it and will be disconnected\./,
    );
    await eventually(() => expect(byTestId('plugins.row.csv-files')).toBeNull());
  });
});

describe('a new version that fails its handshake', () => {
  it('shows the reason and Roll back to the previous version', async () => {
    const m = await opened();
    await installedCsv(m, {
      version: '0.2.0',
      previousVersion: '0.1.0',
      status: 'unavailable',
      unavailable: { reason: 'handshake', message: 'It exited with code 3.' },
      update: null,
    });
    await m.open();
    expect(textOf('plugins.row.csv-files.status')).toBe("Unavailable: didn't start. It exited with code 3.");
    expect(textOf('plugins.row.csv-files.rollback')).toBe('Roll back to 0.1.0');
    expect(byTestId('plugins.row.csv-files.update')).toBeNull();
  });
});

describe('install from file', () => {
  it("opens main's dialog with grant `plugin` and the .suitedriver filter, then calls plugins.installFile", async () => {
    const m = await opened();
    const platform = m.app.shell.featureContext.platform;
    const openFile = vi.fn(() => Promise.resolve(['/Users/me/csv.suitedriver']));
    Object.assign(platform, { isElectron: true, openFile });
    overrideCore(m.app, { 'plugins.installFile': () => ({ installId: 'f1' }) });
    await m.open();
    await click('plugins.installFile');
    expect(openFile).toHaveBeenCalledWith(
      expect.objectContaining({
        grant: 'plugin',
        filters: [{ name: 'Driver', extensions: ['suitedriver'] }],
      }),
    );
    await eventually(() => expect(byTestId('plugins.progress.f1')).not.toBeNull());
  });

  it('does nothing when the dialog is cancelled', async () => {
    const m = await opened();
    const installFile = vi.fn(() => ({ installId: 'f1' }));
    Object.assign(m.app.shell.featureContext.platform, {
      isElectron: true,
      openFile: () => Promise.resolve(null),
    });
    overrideCore(m.app, { 'plugins.installFile': installFile });
    await m.open();
    await click('plugins.installFile');
    expect(installFile).not.toHaveBeenCalled();
  });
});

/** Like eventually, returning what `check` returns. */
async function eventually2<T>(check: () => T): Promise<T> {
  let result: T | undefined;
  await eventually(() => {
    result = check();
  });
  return result as T;
}
