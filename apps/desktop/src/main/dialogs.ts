import { dialog, shell } from 'electron';

import { IPC } from '../shared/handshake';
import * as check from '../shared/validate';
import { openDialogOptions, openResult, saveResult, sqlFileGrants } from './dialog-options';
import { onInvoke, onMessage, type IpcDeps } from './ipc';
import { openExternalUrl } from './open-external';

// Dialogs and the shell (WP 1.8 item 7): native open, save and directory dialogs attached to the asking window,
// external links limited to https: and mailto:, and reveal in folder. The .sql files the user picks in any dialog whose
// filter is .sql alone are granted to the core before the page gets their paths (file-grants.ts, ROB-89).

export function registerDialogIpc(
  deps: Pick<IpcDeps, 'windowFor'> & { grant(paths: readonly string[]): Promise<void> },
): void {
  onInvoke(deps, IPC.openFile, async ({ window }, options) => {
    const request = check.openFileOptions(options);
    const paths = openResult(await dialog.showOpenDialog(window, openDialogOptions(request, 'file')));
    const granted = sqlFileGrants(request, paths ?? []);
    if (granted.length > 0) await deps.grant(granted);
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
    const granted = sqlFileGrants(request, path === null ? [] : [path]);
    if (granted.length > 0) await deps.grant(granted);
    return path;
  });
  onInvoke(deps, IPC.openExternal, (_sender, value) => openExternalUrl(check.url(value)));
  onMessage(deps, IPC.showItemInFolder, (_sender, path) => shell.showItemInFolder(check.filePath(path)));
}
