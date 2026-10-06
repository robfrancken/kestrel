import { dialog, shell } from 'electron';

import { IPC } from '../shared/handshake';
import * as check from '../shared/validate';
import { isAllowedExternalUrl, openDialogOptions, openResult, saveResult } from './dialog-options';
import { onInvoke, onMessage, type IpcDeps } from './ipc';

// Dialogs and the shell (WP 1.8 item 7): native open, save and directory dialogs attached to the asking window,
// external links limited to https: and mailto:, and reveal in folder.

export function registerDialogIpc(deps: Pick<IpcDeps, 'windowFor'>): void {
  onInvoke(deps, IPC.openFile, async ({ window }, options) =>
    openResult(
      await dialog.showOpenDialog(window, openDialogOptions(check.openFileOptions(options), 'file')),
    ),
  );
  onInvoke(deps, IPC.openDirectory, async ({ window }, options) => {
    const result = await dialog.showOpenDialog(
      window,
      openDialogOptions(check.openDirectoryOptions(options), 'directory'),
    );
    return openResult(result)?.[0] ?? null;
  });
  onInvoke(deps, IPC.saveFile, async ({ window }, options) => {
    const request = check.saveFileOptions(options);
    return saveResult(
      await dialog.showSaveDialog(window, {
        ...(request.title === undefined ? {} : { title: request.title }),
        ...(request.defaultPath === undefined ? {} : { defaultPath: request.defaultPath }),
        ...(request.filters === undefined ? {} : { filters: request.filters }),
      }),
    );
  });
  onInvoke(deps, IPC.openExternal, async (_sender, value) => {
    const url = check.url(value);
    if (!isAllowedExternalUrl(url)) throw new Error('Only https: and mailto: links can be opened.');
    await shell.openExternal(url);
  });
  onMessage(deps, IPC.showItemInFolder, (_sender, path) => shell.showItemInFolder(check.filePath(path)));
}
