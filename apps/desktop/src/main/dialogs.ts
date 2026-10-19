import { dialog, shell } from 'electron';

import { IPC } from '../shared/handshake';
import * as check from '../shared/validate';
import { dialogGrants, openDialogOptions, openResult, saveResult } from './dialog-options';
import type { FileGrants } from './file-grants';
import { onInvoke, onMessage, type IpcDeps } from './ipc';
import { openExternalUrl } from './open-external';

// Dialogs and the shell (WP 1.8 item 7): native open, save and directory dialogs attached to the asking window,
// external links limited to https: and mailto:, and reveal in folder. What the user picks is granted to the core
// before the page gets the paths (dialog-options.ts `dialogGrants`, file-grants.ts; ROB-89, ROB-99).

export function registerDialogIpc(deps: Pick<IpcDeps, 'windowFor'> & Pick<FileGrants, 'grant'>): void {
  const granted = (grants: ReturnType<typeof dialogGrants>): Promise<unknown> =>
    Promise.all(grants.map(({ access, paths }) => deps.grant(access, paths)));
  onInvoke(deps, IPC.openFile, async ({ window }, options) => {
    const request = check.openFileOptions(options);
    const paths = openResult(await dialog.showOpenDialog(window, openDialogOptions(request, 'file')));
    await granted(dialogGrants(request, 'open', paths ?? []));
    return paths;
  });
  onInvoke(deps, IPC.openDirectory, async ({ window }, options) => {
    const request = check.openDirectoryOptions(options);
    const path =
      openResult(await dialog.showOpenDialog(window, openDialogOptions(request, 'directory')))?.[0] ?? null;
    await granted(dialogGrants(request, 'directory', path === null ? [] : [path]));
    return path;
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
    await granted(dialogGrants(request, 'save', path === null ? [] : [path]));
    return path;
  });
  onInvoke(deps, IPC.openExternal, (_sender, value) => openExternalUrl(check.url(value)));
  onMessage(deps, IPC.showItemInFolder, (_sender, path) => shell.showItemInFolder(check.filePath(path)));
}
