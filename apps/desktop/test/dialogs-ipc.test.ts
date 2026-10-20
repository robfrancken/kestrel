import path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { IPC } from '../src/shared/handshake';

// The dialogs' IPC handlers with Electron stood in (review of #106): where a granting dialog opens before any granting
// dialog has returned a folder, and after.

interface Stand {
  handlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>;
  /** The Documents folder app.getPath answers with, or null when it has none. */
  documents: string | null;
  /** Whether the home folder has a .ssh folder. */
  ssh: boolean;
  showSaveDialog: ReturnType<typeof vi.fn>;
  showOpenDialog: ReturnType<typeof vi.fn>;
}

const electron = vi.hoisted((): Stand => ({
  handlers: new Map(),
  documents: '/Users/me/Documents',
  ssh: false,
  showSaveDialog: vi.fn(),
  showOpenDialog: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) =>
      electron.handlers.set(channel, handler),
    on: () => undefined,
  },
  app: {
    getPath: (name: string) => {
      if (name !== 'documents' || electron.documents === null) throw new Error(`no ${name} folder`);
      return electron.documents;
    },
  },
  dialog: { showSaveDialog: electron.showSaveDialog, showOpenDialog: electron.showOpenDialog },
  shell: { showItemInFolder: () => undefined },
}));
vi.mock('node:fs', async (original) => ({
  ...(await original<typeof import('node:fs')>()),
  existsSync: (folder: string) =>
    folder === electron.documents || (electron.ssh && folder === path.join('/Users/me', '.ssh')),
}));
vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  homedir: () => '/Users/me',
}));

const { registerDialogIpc } = await import('../src/main/dialogs');

const invoke = (channel: string, options: unknown) =>
  electron.handlers.get(channel)?.({ sender: {} }, options) as Promise<unknown>;

beforeEach(() => {
  electron.handlers.clear();
  electron.documents = '/Users/me/Documents';
  electron.ssh = false;
  electron.showSaveDialog
    .mockReset()
    .mockResolvedValue({ canceled: false, filePath: '/Users/me/exports/a.csv' });
  electron.showOpenDialog
    .mockReset()
    .mockResolvedValue({ canceled: false, filePaths: ['/Users/me/data/b.csv'] });
  registerDialogIpc({ windowFor: () => ({ id: 'w1', window: {} as never }), grant: () => Promise.resolve() });
});

const savedAt = (call: number) =>
  (electron.showSaveDialog.mock.calls[call]?.[1] as { defaultPath?: string }).defaultPath;
const openedAt = (call: number) =>
  (electron.showOpenDialog.mock.calls[call]?.[1] as { defaultPath?: string }).defaultPath;

describe('where a granting dialog opens', () => {
  it("starts in the user's Documents, never where the system remembers, then in the last granted folder", async () => {
    await invoke(IPC.saveFile, { defaultPath: '/Users/me/.ssh/orders.csv', grant: true });
    expect(savedAt(0)).toBe(path.join('/Users/me/Documents', 'orders.csv'));
    await invoke(IPC.openFile, { grant: true });
    expect(openedAt(0)).toBe('/Users/me/exports');
    await invoke(IPC.openDirectory, { grant: true });
    expect(openedAt(1)).toBe('/Users/me/data');
  });

  it('starts in the home folder where there is no Documents folder', async () => {
    electron.documents = null;
    await invoke(IPC.openFile, { grant: true });
    expect(openedAt(0)).toBe('/Users/me');
  });

  it('leaves a dialog that grants nothing where the page asks, and remembers nothing from it', async () => {
    await invoke(IPC.openFile, { defaultPath: '/Users/me/queries' });
    expect(openedAt(0)).toBe('/Users/me/queries');
    await invoke(IPC.saveFile, { defaultPath: 'q.sql' });
    expect(savedAt(0)).toBe('q.sql');
    await invoke(IPC.openFile, { grant: true });
    expect(openedAt(1)).toBe('/Users/me/Documents');
  });
});

// ROB-121.
describe('purpose dialogs', () => {
  const options = (call: number) =>
    electron.showOpenDialog.mock.calls[call]?.[1] as {
      defaultPath?: string;
      title?: string;
      message?: string;
      properties: string[];
    };

  it("a key dialog opens in ~/.ssh with hidden files shown, and ignores the page's defaultPath and title", async () => {
    electron.ssh = true;
    await invoke(IPC.openFile, {
      grant: 'key',
      title: 'Evil',
      defaultPath: '/Users/me/Library/LaunchAgents',
    });
    expect(options(0).defaultPath).toBe(path.join('/Users/me', '.ssh'));
    expect(options(0).properties).toContain('showHiddenFiles');
    expect(options(0).title).toContain('key file');
    expect(options(0).message).toBe(options(0).title);
  });

  it('a key dialog opens like other granting dialogs where there is no ~/.ssh, and does not move the last folder', async () => {
    await invoke(IPC.openFile, { grant: 'key' });
    expect(options(0).defaultPath).toBe('/Users/me/Documents');
    expect(options(0).properties).not.toContain('showHiddenFiles');
    await invoke(IPC.openFile, { grant: true });
    expect(options(1).defaultPath).toBe('/Users/me/Documents');
  });

  it("database and project dialogs use main's own title and message", async () => {
    await invoke(IPC.openFile, { grant: 'database', title: 'Evil' });
    expect(options(0).title).not.toBe('Evil');
    expect(options(0).message).toBe(options(0).title);
    expect(options(0).title).toContain('database file');
    await invoke(IPC.openDirectory, { grant: 'project', title: 'Evil' });
    expect(options(1).title).toContain('folder');
    expect(options(1).message).toBe(options(1).title);
    await invoke(IPC.saveFile, { grant: 'database', title: 'Evil' });
    const save = electron.showSaveDialog.mock.calls[0]?.[1] as { title?: string; message?: string };
    expect(save.title).toContain('creates the database file');
    expect(save.message).toBe(save.title);
  });
});
