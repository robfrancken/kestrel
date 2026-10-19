import { existsSync } from 'node:fs';
import { homedir } from 'node:os';

import { app, dialog, shell } from 'electron';

import { IPC, type FileGrantAccess } from '../shared/handshake';
import * as check from '../shared/validate';
import {
  dialogDefaultPath,
  dialogGrants,
  grantStartFolder,
  keyStartFolder,
  lastGrantedFolder,
  openDialogOptions,
  openResult,
  purposeText,
  saveResult,
} from './dialog-options';
import type { FileGrants } from './file-grants';
import { onInvoke, onMessage, type IpcDeps } from './ipc';
import { openExternalUrl } from './open-external';

// Dialogs and the shell (WP 1.8 item 7): native open, save and directory dialogs attached to the asking window,
// external links limited to https: and mailto:, and reveal in folder. What the user picks is granted to the core
// before the page gets the paths (dialog-options.ts `dialogGrants`, file-grants.ts; ROB-89, ROB-99), and a dialog that
// grants opens where main decides, never in a folder the page names (`dialogDefaultPath`, review of #102).

export function registerDialogIpc(deps: Pick<IpcDeps, 'windowFor'> & Pick<FileGrants, 'grant'>): void {
  // The folder the last granting dialog returned, where the next one opens (dialog-options.ts `dialogDefaultPath`);
  // before any has, the user's Documents (`grantStartFolder`).
  let lastFolder: string | null = null;
  const startFolder = (): string => grantStartFolder(() => app.getPath('documents'), homedir(), existsSync);
  /** ~/.ssh for a key dialog (main's choice, ROB-121), where there is one. */
  const keyFolder = (request: { grant?: boolean | string }): string | null =>
    request.grant === 'key' ? keyStartFolder(homedir(), existsSync) : null;
  /** The request with the folder or file the dialog opens on, as main decides for a granting dialog. */
  const placed = <T extends { defaultPath?: string; grant?: boolean | string }>(
    request: T,
    kind: 'open' | 'save' | 'directory',
  ): T => {
    const defaultPath = dialogDefaultPath(request, kind, lastFolder ?? startFolder(), keyFolder(request));
    const copy = { ...request };
    delete copy.defaultPath;
    return defaultPath === undefined ? copy : { ...copy, defaultPath };
  };
  /** Grants what the user picked, then remembers its folder for the next granting dialog. */
  const granted = async (
    request: {
      filters?: readonly { extensions: readonly string[] }[];
      grant?: boolean | FileGrantAccess;
    },
    kind: 'open' | 'save' | 'directory',
    paths: readonly string[],
  ): Promise<void> => {
    await Promise.all(
      dialogGrants(request, kind, paths).map(({ access, paths: some }) => deps.grant(access, some)),
    );
    lastFolder = lastGrantedFolder(request, kind, paths, lastFolder);
  };
  onInvoke(deps, IPC.openFile, async ({ window }, options) => {
    const request = check.openFileOptions(options);
    const paths = openResult(
      await dialog.showOpenDialog(
        window,
        openDialogOptions(placed(request, 'open'), 'file', keyFolder(request) !== null),
      ),
    );
    await granted(request, 'open', paths ?? []);
    return paths;
  });
  onInvoke(deps, IPC.openDirectory, async ({ window }, options) => {
    const request = check.openDirectoryOptions(options);
    const path =
      openResult(
        await dialog.showOpenDialog(window, openDialogOptions(placed(request, 'directory'), 'directory')),
      )?.[0] ?? null;
    await granted(request, 'directory', path === null ? [] : [path]);
    return path;
  });
  onInvoke(deps, IPC.saveFile, async ({ window }, options) => {
    const request = check.saveFileOptions(options);
    const { defaultPath, filters } = placed(request, 'save');
    const path = saveResult(
      await dialog.showSaveDialog(window, {
        ...purposeText(request, 'save'),
        ...(defaultPath === undefined ? {} : { defaultPath }),
        ...(filters === undefined ? {} : { filters }),
      }),
    );
    await granted(request, 'save', path === null ? [] : [path]);
    return path;
  });
  onInvoke(deps, IPC.openExternal, (_sender, value) => openExternalUrl(check.url(value)));
  onMessage(deps, IPC.showItemInFolder, (_sender, path) => shell.showItemInFolder(check.filePath(path)));
}
