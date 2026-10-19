import { dialog, shell } from 'electron';

import { IPC } from '../shared/handshake';
import * as check from '../shared/validate';
import { openDialogOptions, openResult, saveResult } from './dialog-options';
import { onInvoke, onMessage, type IpcDeps } from './ipc';
import { openExternalUrl } from './open-external';

// Dialogs and the shell (WP 1.8 item 7): native open, save and directory dialogs attached to the asking window,
// external links limited to https: and mailto:, and reveal in folder. The files the user picks in the open and save
// dialogs are granted to the core before the page gets their paths (file-grants.ts, ROB-89).

export function registerDialogIpc(
  deps: Pick<IpcDeps, 'windowFor'> & { grant(paths: readonly string[]): Promise<void> },
): void {
  onInvoke(deps, IPC.openFile, async ({ window }, options) => {
    const paths = openResult(
      await dialog.showOpenDialog(window, openDialogOptions(check.openFileOptions(options), 'file')),
    );
    if (paths !== null) await deps.grant(paths);
    return paths;
  });
  onInvoke(deps, IPC.openDirectory, async ({ window }, options) => {
    const result = await dialog.showOpenDialog(
      window,
      openDialogOptions(check.openDirectoryOptions(options), 'directory'),
    );
    return openResult(result)?.[0] ?? null;
  });
  onInvoke(deps, IPC.saveFile, async ({ window }, options) => {
    const request = check.saveFileOptions(options);
    const path = saveResult(
      await dialog.showSaveDialog(window, {
        ...(request.title === undefined ? {} : { title: request.title }),
        ...(request.defaultPath === undefined ? {} : { defaultPath: request.defaultPath }),
        ...(request.filters === undefined ? {} : { filters: request.filters }),
      }),
    );
    if (path !== null) await deps.grant([path]);
    return path;
  });
  onInvoke(deps, IPC.openExternal, (_sender, value) => openExternalUrl(check.url(value)));
  onMessage(deps, IPC.showItemInFolder, (_sender, path) => shell.showItemInFolder(check.filePath(path)));
}
