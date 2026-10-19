import path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { IPC } from '../src/shared/handshake';

// The dialogs' IPC handlers with Electron stood in (review of #106): where a granting dialog opens before any granting
// dialog has returned a folder, and after.

interface Stand {
  handlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>;
  /** The Documents folder app.getPath answers with, or null when it has none. */
  documents: string | null;
  showSaveDialog: ReturnType<typeof vi.fn>;
  showOpenDialog: ReturnType<typeof vi.fn>;
}

const electron = vi.hoisted((): Stand => ({
  handlers: new Map(),
  documents: '/Users/me/Documents',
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
  existsSync: (folder: string) => folder === electron.documents,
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
